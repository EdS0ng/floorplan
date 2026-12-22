// fp2 (fork): the map model. A map whose architecture.json declares "lanes" gets a level, a role and a lane on
// its nodes; a map without lanes is built exactly as before. Everything here is a made-up corner shop.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { SKILL, lib, makeProject, shopApp, scanAndBuild, run, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';

const { LEVELS, ROLES, NODE_FIELDS, modelOn, readLanes, applyLaneKinds, prepareModel, deriveLevels, levelFits, effectiveRoles, checkModel, nodeFields, metaModel } = await lib('model.mjs');

const KINDS = ['ui', 'service', 'worker', 'library', 'feature', 'data', 'config', 'test', 'script', 'infra', 'external'];
const hint = (word, options) => { const near = options.find((o) => o[0] === word[0]); return near ? ` — did you mean "${near}"?` : ''; };
const OPTS = { nodeKinds: KINDS, didYouMean: hint };
const LANES = [
  { id: 'web', label: 'Website', kind: 'ui' },
  { id: 'server', label: 'Server', kind: 'service' },
  { id: 'common', label: 'Shared code', kind: 'library' },
];
/** The model for a list of nodes, checked: { model, errors, warnings }. Pass `false` for a map without lanes. */
const check = (nodes, lanes = LANES) => {
  const arch = { ...(lanes === false ? {} : { lanes }), nodes };
  const model = prepareModel(arch, OPTS);
  const { errors, warnings } = checkModel(model, nodes, OPTS);
  return { model, errors: [...model.errors, ...errors], warnings };
};

// ---------- lanes ----------
test('lanes: a sound list comes back in the order written, as id, label and kind', () => {
  const r = readLanes([...LANES.map((l) => ({ ...l })), { id: 'jobs', label: 'Jobs', kind: 'worker', colour: 'blue' }], OPTS);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.lanes, [...LANES, { id: 'jobs', label: 'Jobs', kind: 'worker' }]);
  assert.deepEqual([...r.declared], ['web', 'server', 'common', 'jobs']);
});

test('lanes: each mistake is named where it is', () => {
  for (const bad of [null, {}, 'web', []]) assert.deepEqual(readLanes(bad, OPTS).errors, ['lanes must be a non-empty array of { id, label, kind }']);
  const r = readLanes([
    'web',
    { label: 'No id', kind: 'ui' },
    { id: 'my lane', label: 'Spaces', kind: 'ui' },
    { id: 'web', label: 'Website', kind: 'ui' },
    { id: 'web', label: 'Again', kind: 'ui' },
    { id: 'server', kind: 'service' },
    { id: 'jobs', label: 'Jobs', kind: 'servce' },
    { id: 'vendors', label: 'Vendors', kind: 'external' },
  ], OPTS);
  assert.deepEqual(r.errors, [
    'lanes[0] must be an object',
    'lanes[1].id is required',
    'lanes[2] ("my lane").id may only use letters, digits, "_", "-" and "."',
    'lanes[4] ("web").id duplicates an earlier lane',
    'lanes[5] ("server").label is required',
    'lanes[6] ("jobs").kind "servce" must be one of ui, service, worker, library, feature, data, config, test, script, infra — did you mean "service"?',
    `lanes[7] ("vendors").kind can't be "external": a lane holds the project's own code. Use an external node for an outside service.`,
  ]);
  assert.deepEqual(r.lanes, [{ id: 'web', label: 'Website', kind: 'ui' }], 'only the sound lane is kept');
  // a lane that is written but wrong still counts as declared, so the nodes in it are not errors too
  assert.ok(r.declared.has('server') && r.declared.has('jobs'));
});

test('the model is on only when architecture.json has a "lanes" key', () => {
  assert.equal(modelOn({ nodes: [] }), false);
  assert.equal(modelOn({ lanes: LANES, nodes: [] }), true);
  assert.equal(modelOn({ lanes: null }), true, 'a wrong value is still a map that means to use lanes, and gets an error');
  assert.equal(modelOn(null), false);
  assert.deepEqual(prepareModel({ nodes: [] }, OPTS), { on: false, lanes: [], declared: new Set(), errors: [], kindPending: new Set(), levels: new Map(), roles: new Map() });
});

// ---------- kind from the lane ----------
test("a node with a lane and no kind takes the lane's kind; its own kind wins", () => {
  const nodes = [
    { id: 'cart', label: 'Cart', lane: 'web' },
    { id: 'prices', label: 'Prices', lane: 'server', kind: 'data' },
    { id: 'orders', label: 'Orders' },
    { id: 'till', label: 'Till', lane: 'kiosk' },
    null,
  ];
  assert.equal(applyLaneKinds(nodes, LANES), 1);
  assert.deepEqual(nodes.slice(0, 4).map((n) => n.kind), ['ui', 'data', undefined, undefined]);
  // prepareModel does the same on the way in, and leaves a map without lanes alone
  const arch = { lanes: LANES, nodes: [{ id: 'cart', label: 'Cart', lane: 'common' }] };
  prepareModel(arch, OPTS);
  assert.equal(arch.nodes[0].kind, 'library');
  const plain = { nodes: [{ id: 'cart', label: 'Cart', lane: 'common' }] };
  assert.equal(prepareModel(plain, OPTS).kindPending.size, 0, 'a map without lanes asks every node for its kind, as before');
  assert.equal(plain.nodes[0].kind, undefined);
});

test('a node whose lane cannot give it a kind is left for the lane error to report', () => {
  const arch = { lanes: [...LANES, { id: 'jobs', label: 'Jobs', kind: 'wroker' }], nodes: [
    { id: 'cart', label: 'Cart', lane: 'web' },
    { id: 'till', label: 'Till', lane: 'kiosk' },
    { id: 'mail', label: 'Mail', lane: 'jobs' },
    { id: 'prices', label: 'Prices', lane: 'kiosk', kind: 'data' },
    { id: 'orders', label: 'Orders' },
  ] };
  const model = prepareModel(arch, OPTS);
  assert.deepEqual([...model.kindPending].map((n) => n.id), ['till', 'mail', 'orders'], 'not the node with its own kind');
  // each of them has its mistake named: the lane that is wrong, or the lane nobody declared
  assert.deepEqual([...model.errors, ...checkModel(model, arch.nodes, OPTS).errors], [
    'lanes[3] ("jobs").kind "wroker" must be one of ui, service, worker, library, feature, data, config, test, script, infra — did you mean "worker"?',
    'nodes[1] ("till").lane "kiosk" must be one of the declared lanes: web, server, common, jobs',
    'nodes[3] ("prices").lane "kiosk" must be one of the declared lanes: web, server, common, jobs',
    `nodes[4] ("orders") has no lane and no kind. Give it a lane (one of web, server, common, jobs), which supplies its kind, or a kind of its own (one of ${KINDS.join(', ')}).`,
  ]);
});

test('a node with neither a lane nor a kind gets one error, about the lane, on a map with lanes', () => {
  const nodes = () => [
    { id: 'shop', label: 'Shop', kind: 'service' },
    { id: 'shop.cart', parent: 'shop', label: 'Cart', paths: ['web/cart/**'] },
    { id: 'shop.orders', parent: 'shop', label: 'Orders' },
    { id: 'tools', label: 'Tools', role: 'tooling', paths: ['scripts/**'] },
  ];
  const either = (id, i) => `nodes[${i}] ("${id}") has no lane and no kind. Give it a lane (one of web, server, common), which supplies its kind, or a kind of its own (one of ${KINDS.join(', ')}).`;
  const leaf = 'nodes[1] ("shop.cart") owns files and has no smaller parts, so it needs a lane: one of web, server, common. (A node with the role "tooling" needs none.) The lane also supplies its kind: it has none of its own.';
  assert.deepEqual(check(nodes()).errors, [leaf, either('shop.orders', 2), either('tools', 3)]);
  // through the build: the same errors, and none that says kind "undefined"
  const root = makeProject({ 'web/cart/a.js': 'export const a = 1;\n', 'scripts/b.js': 'export const b = 1;\n' }, { arch: { project: { name: 'Shop' }, lanes: LANES, nodes: nodes() } });
  const errors = (change) => {
    const file = path.join(root, 'floorplan', 'architecture.json');
    if (change) { const a = readJson(file); change(a); writeJson(file, a); }
    try { return JSON.parse(run('build.mjs', root, '--check', '--json')).errors; } catch (e) { return JSON.parse(e.stdout).errors; }
  };
  try {
    run('scan.mjs', root);
    assert.deepEqual(errors(), [leaf, either('shop.orders', 2), either('tools', 3)]);
    // a kind that is wrong is still named as upstream names it
    assert.ok(errors((a) => { a.nodes[2].kind = 'servce'; }).includes('nodes[2] ("shop.orders").kind "servce" must be one of ' + KINDS.join(', ') + ' — did you mean "service"?'));
    // without lanes, upstream's message; with a "lanes" list that holds none, there is no lane to offer
    const upstream = 'nodes[1] ("shop.cart").kind "undefined" must be one of ' + KINDS.join(', ');
    assert.ok(errors((a) => { a.lanes = []; }).includes(upstream));
    assert.ok(errors((a) => { delete a.lanes; delete a.nodes[3].role; }).includes(upstream));
  } finally { cleanup(root); }
});

// ---------- levels ----------
test('levels come from the parent: system, then domain, then modules all the way down', () => {
  const levels = deriveLevels([
    { id: 'shop', kind: 'service' },
    { id: 'shop.orders', parent: 'shop', kind: 'feature' },
    { id: 'shop.orders.pages', parent: 'shop.orders', kind: 'ui' },
    { id: 'shop.orders.pages.forms', parent: 'shop.orders.pages', kind: 'ui' },
    { id: 'bank', kind: 'external' },
  ]);
  assert.deepEqual(Object.fromEntries(levels), { shop: 'system', 'shop.orders': 'domain', 'shop.orders.pages': 'module', 'shop.orders.pages.forms': 'module', bank: null });
});

test("a node's own level wins, and its children go by it", () => {
  const levels = deriveLevels([
    { id: 'orders', kind: 'feature', level: 'domain' },
    { id: 'orders.pages', parent: 'orders', kind: 'ui' },
    { id: 'catalog', kind: 'feature', level: 'module' },
    { id: 'catalog.search', parent: 'catalog', kind: 'feature' },
    { id: 'shop', kind: 'service' },
    { id: 'shop.till', parent: 'shop', kind: 'ui', level: 'module' },
    { id: 'shop.till.keys', parent: 'shop.till', kind: 'ui' },
    { id: 'odd', kind: 'service', level: 'region' },
  ]);
  assert.deepEqual(Object.fromEntries(levels), {
    orders: 'domain', 'orders.pages': 'module', catalog: 'module', 'catalog.search': 'module',
    shop: 'system', 'shop.till': 'module', 'shop.till.keys': 'module', odd: 'system',
  });
});

test('an external node has no level and is skipped on the way up; a missing parent or a cycle counts as no parent', () => {
  const levels = deriveLevels([
    { id: 'shop', kind: 'service' },
    { id: 'shop.outside', parent: 'shop', kind: 'external' },
    { id: 'shop.outside.glue', parent: 'shop.outside', kind: 'library' },
    { id: 'lost', parent: 'nowhere', kind: 'service' },
    { id: 'a', parent: 'b', kind: 'service' },
    { id: 'b', parent: 'a', kind: 'service' },
  ]);
  assert.equal(levels.get('shop.outside'), null);
  assert.equal(levels.get('shop.outside.glue'), 'domain');
  assert.equal(levels.get('lost'), 'system');
  assert.ok(LEVELS.includes(levels.get('a')) && LEVELS.includes(levels.get('b')), 'a cycle still ends');
});

test('nesting order: system, domain, module, and only a module sits under its own level', () => {
  assert.deepEqual(LEVELS, ['system', 'domain', 'module']);
  for (const [level, above, fits] of [
    ['system', null, true], ['domain', null, true], ['module', null, true],
    ['domain', 'system', true], ['module', 'system', true], ['module', 'domain', true], ['module', 'module', true],
    ['system', 'system', false], ['domain', 'domain', false], ['system', 'domain', false], ['system', 'module', false], ['domain', 'module', false],
  ]) assert.equal(levelFits(level, above), fits, `${level} under ${above}`);
});

test('the nesting order is checked only where a node sets its level', () => {
  const r = check([
    { id: 'shop', label: 'Shop', kind: 'service' },
    { id: 'shop.orders', parent: 'shop', label: 'Orders', kind: 'feature' },
    { id: 'shop.orders.pages', parent: 'shop.orders', label: 'Pages', kind: 'ui', level: 'domain' },
    { id: 'shop.orders.pages.forms', parent: 'shop.orders.pages', label: 'Forms', kind: 'ui' },
    { id: 'shop.branch', parent: 'shop', label: 'Branch', kind: 'service', level: 'system' },
    { id: 'shop.catalog', parent: 'shop', label: 'Catalog', kind: 'feature', level: 'modul' },
  ]);
  assert.deepEqual(r.errors, [
    'nodes[2] ("shop.orders.pages").level "domain" does not fit under "shop.orders", which is a domain: the order is system, domain, module, and only a module may sit under another module',
    'nodes[4] ("shop.branch").level "system" does not fit under "shop", which is a system: the order is system, domain, module, and only a module may sit under another module',
    'nodes[5] ("shop.catalog").level "modul" must be one of system, domain, module — did you mean "module"?',
  ]);
  // a level that fits is taken as written: a module straight under a system, and top nodes that are domains
  assert.deepEqual(check([
    { id: 'shop', label: 'Shop', kind: 'service' },
    { id: 'shop.till', parent: 'shop', label: 'Till', kind: 'ui', level: 'module' },
    { id: 'orders', label: 'Orders', kind: 'feature', level: 'domain' },
  ]).errors, []);
});

// ---------- roles ----------
test("a node's role is its own, else its nearest ancestor's, else product", () => {
  assert.deepEqual(ROLES, ['product', 'shared', 'root', 'tooling']);
  const roles = effectiveRoles([
    { id: 'shop', kind: 'service' },
    { id: 'shop.orders', parent: 'shop', kind: 'feature' },
    { id: 'shop.kit', parent: 'shop', kind: 'library', role: 'shared' },
    { id: 'shop.kit.money', parent: 'shop.kit', kind: 'library' },
    { id: 'shop.kit.money.demo', parent: 'shop.kit.money', kind: 'ui', role: 'product' },
    { id: 'tools', kind: 'script', role: 'tooling' },
    { id: 'tools.seed', parent: 'tools', kind: 'script' },
    { id: 'bank', kind: 'external', role: 'shared' },
    { id: 'odd', kind: 'service', role: 'helper' },
  ]);
  assert.deepEqual(Object.fromEntries(roles), {
    shop: 'product', 'shop.orders': 'product', 'shop.kit': 'shared', 'shop.kit.money': 'shared', 'shop.kit.money.demo': 'product',
    tools: 'tooling', 'tools.seed': 'tooling', bank: null, odd: 'product',
  });
});

// ---------- lane, role and level on the nodes ----------
test('a leaf that owns files needs a lane, unless its role is tooling', () => {
  const r = check([
    { id: 'shop', label: 'Shop', kind: 'service' },
    { id: 'shop.orders', parent: 'shop', label: 'Orders', kind: 'feature', paths: ['orders/shared/**'] },
    { id: 'shop.orders.pages', parent: 'shop.orders', label: 'Pages', lane: 'web', paths: ['web/orders/**'] },
    { id: 'shop.orders.api', parent: 'shop.orders', label: 'Endpoints', kind: 'service', paths: ['server/orders/**'] },
    { id: 'shop.catalog', parent: 'shop', label: 'Catalog', kind: 'feature', paths: ['server/catalog/**'] },
    { id: 'shop.plans', parent: 'shop', label: 'Plans', kind: 'feature' },
    { id: 'tools', label: 'Tools', kind: 'script', role: 'tooling', paths: ['scripts/**'] },
    { id: 'chores', label: 'Chores', kind: 'script', role: 'tooling' },
    { id: 'chores.lint', parent: 'chores', label: 'Lint', kind: 'config', paths: ['lint/**'] },
    { id: 'bank', label: 'Bank', kind: 'external' },
  ]);
  assert.deepEqual(r.errors, [
    'nodes[3] ("shop.orders.api") owns files and has no smaller parts, so it needs a lane: one of web, server, common. (A node with the role "tooling" needs none.)',
    'nodes[4] ("shop.catalog") owns files and has no smaller parts, so it needs a lane: one of web, server, common. (A node with the role "tooling" needs none.)',
  ]);
  assert.deepEqual(r.warnings, []);
});

test('a lane, role or level that is not one of the choices is named, with the nearest one', () => {
  const r = check([
    { id: 'cart', label: 'Cart', kind: 'ui', lane: 'wbe', paths: ['web/cart/**'] },
    { id: 'prices', label: 'Prices', lane: 'server', role: 'shard', paths: ['server/prices/**'] },
    { id: 'till', label: 'Till', lane: 7, kind: 'ui' },
  ]);
  assert.deepEqual(r.errors, [
    'nodes[0] ("cart").lane "wbe" must be one of the declared lanes: web, server, common — did you mean "web"?',
    'nodes[1] ("prices").role "shard" must be one of product, shared, root, tooling — did you mean "shared"?',
    'nodes[2] ("till").lane "7" must be one of the declared lanes: web, server, common',
  ]);
});

test('with a wrong "lanes" list, that is the one error: the nodes in lanes are not errors too', () => {
  const r = check([{ id: 'cart', label: 'Cart', kind: 'ui', lane: 'web', paths: ['web/cart/**'] }, { id: 'prices', label: 'Prices', kind: 'data', paths: ['server/prices/**'] }], []);
  assert.deepEqual(r.errors, ['lanes must be a non-empty array of { id, label, kind }']);
});

test('an external node sits outside the model: what it sets is ignored, with a warning', () => {
  const nodes = [
    { id: 'shop', label: 'Shop', kind: 'service' },
    { id: 'bank', label: 'Bank', kind: 'external', lane: 'server', role: 'shared' },
    { id: 'post', label: 'Post', kind: 'external', level: 'system' },
  ];
  const r = check(nodes);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, [
    'nodes[1] ("bank") is external but has lane and role; external nodes sit outside the lanes, roles and levels, so they are ignored',
    'nodes[2] ("post") is external but has level; external nodes sit outside the lanes, roles and levels, so it is ignored',
  ]);
  assert.deepEqual(nodeFields(r.model, nodes[1]), {});
  assert.deepEqual(nodeFields(r.model, nodes[0]), { level: 'system', role: 'product' });
});

test('on a map without lanes, a node that uses lane, role or level is an error that says what to add', () => {
  assert.deepEqual(NODE_FIELDS, ['lane', 'role', 'level']);
  const nodes = [
    { id: 'cart', label: 'Cart', kind: 'ui', lane: 'web', role: 'shared', level: 'module' },
    { id: 'prices', label: 'Prices', kind: 'data', role: 'shared' },
    { id: 'till', label: 'Till', kind: 'ui' },
  ];
  const r = check(nodes, false);
  assert.deepEqual(r.errors, [
    'nodes[0] ("cart") has lane, role and level, but architecture.json declares no "lanes". Add "lanes" at the top level to use lane, role and level, or take them out.',
    'nodes[1] ("prices") has role, but architecture.json declares no "lanes". Add "lanes" at the top level to use lane, role and level, or take it out.',
  ]);
  assert.equal(r.model.on, false);
  for (const n of nodes) assert.deepEqual(nodeFields(r.model, n), {}, 'a map without lanes carries none of the fields');
});

test('what graph.json carries: level and role on every node of ours, the lane where one is set, and the lanes in order', () => {
  const nodes = [
    { id: 'shop', label: 'Shop', kind: 'service' },
    { id: 'shop.kit', parent: 'shop', label: 'Kit', kind: 'library', role: 'shared' },
    { id: 'shop.kit.money', parent: 'shop.kit', label: 'Money', lane: 'common', paths: ['common/**'] },
  ];
  const r = check(nodes);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(nodes.map((n) => nodeFields(r.model, n)), [
    { level: 'system', role: 'product' },
    { level: 'domain', role: 'shared' },
    { level: 'module', role: 'shared', lane: 'common' },
  ]);
  assert.deepEqual(metaModel(r.model), { lanes: LANES });
});

// ---------- the answer schema ----------
test('workflow.json: the architecture schema knows the new fields, with the same choices as the build', () => {
  const S = readJson(path.join(SKILL, 'workflow.json')).schemas.architecture;
  const node = S.properties.nodes.items;
  assert.deepEqual(node.properties.role.enum, ROLES);
  assert.deepEqual(node.properties.level.enum, LEVELS);
  assert.equal(node.properties.lane.type, 'string');
  assert.deepEqual(node.required, ['id', 'label'], "a node in a lane may leave its kind to the lane; the build still asks every other node for one");
  const lane = S.properties.lanes.items;
  assert.deepEqual(lane.required, ['id', 'label', 'kind']);
  assert.equal(lane.additionalProperties, false);
  assert.equal(lane.properties.id.pattern, node.properties.id.pattern, 'lane ids follow the rule for node ids');
  assert.deepEqual(lane.properties.kind.enum, node.properties.kind.enum.filter((k) => k !== 'external'));
  assert.deepEqual(node.properties.kind.enum, KINDS);
  // read by later steps, declared now so the schema needs no second change
  assert.deepEqual(S.properties.git.enum, ['authored']);
  assert.deepEqual(S.properties.tests.properties.patterns, { type: 'array', items: { type: 'string' } });
});

// ---------- end to end ----------
const CORNER_SHOP = {
  'package.json': JSON.stringify({ name: 'corner-shop', type: 'module', dependencies: { express: '^4.19.0' } }),
  'web/main.js': `import { listOrders } from './orders/list.js';\nlistOrders();\n`,
  'web/orders/list.js': `import { asMoney } from '../../common/money.js';\n/** Shows every order. */\nexport const listOrders = () => fetch('/api/orders').then((r) => r.json()).then((o) => o.map((x) => asMoney(x.total)));\n`,
  'server/main.js': `import express from 'express';\nimport orders from './orders/routes.js';\nimport { items } from './catalog/items.js';\nconst app = express();\napp.use('/api', orders);\napp.listen(3000, () => items());\n`,
  'server/orders/routes.js': `import { Router } from 'express';\nimport { asMoney } from '../../common/money.js';\nconst router = Router();\nrouter.get('/orders', async (req, res) => { res.json([{ total: asMoney(5) }]); });\nexport default router;\n`,
  'server/catalog/items.js': `/** Everything on the shelves. */\nexport const items = () => ['tea', 'bread'];\n`,
  'common/money.js': `/** Pence as pounds and pence. */\nexport const asMoney = (pence) => (pence / 100).toFixed(2);\n`,
  'scripts/seed.js': `console.log('seeding the shelves');\n`,
};
const CORNER_ARCH = {
  project: { name: 'Corner shop', summary: 'A made-up shop.' },
  lanes: LANES,
  nodes: [
    { id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.' },
    { id: 'shop.start', parent: 'shop', label: 'Starting up', kind: 'feature', role: 'root', summary: 'Where each side starts.' },
    { id: 'shop.start.web', parent: 'shop.start', label: 'Website start', lane: 'web', summary: 'Starts the website.', paths: ['web/main.js'] },
    { id: 'shop.start.server', parent: 'shop.start', label: 'Server start', lane: 'server', summary: 'Starts the server.', paths: ['server/main.js'] },
    { id: 'shop.orders', parent: 'shop', label: 'Orders', kind: 'feature', summary: 'Taking and listing orders.' },
    { id: 'shop.orders.pages', parent: 'shop.orders', label: 'Order pages', lane: 'web', summary: 'The order pages.', paths: ['web/orders/**'] },
    { id: 'shop.orders.api', parent: 'shop.orders', label: 'Order requests', lane: 'server', kind: 'feature', summary: 'Answers order requests.', paths: ['server/orders/**'] },
    { id: 'shop.catalog', parent: 'shop', label: 'Catalog', lane: 'server', summary: 'What is on the shelves.', paths: ['server/catalog/**'] },
    { id: 'shop.kit', parent: 'shop', label: 'Kit', kind: 'library', role: 'shared', summary: 'Helpers every side uses.' },
    { id: 'shop.kit.money', parent: 'shop.kit', label: 'Money', lane: 'common', summary: 'Prices as text.', paths: ['common/**'] },
    { id: 'tools', label: 'Tools', kind: 'script', role: 'tooling', summary: 'Scripts for the people who run the shop.', paths: ['scripts/**'] },
    { id: 'bank', label: 'Bank', kind: 'external', summary: 'Takes the payments.' },
  ],
};
const query = (root, ...args) => JSON.parse(execFileSync(process.execPath, [path.join(root, 'floorplan', 'query.mjs'), ...args], { encoding: 'utf8' }));
/** build.mjs on a project that should fail: what it printed, and its JSON result. */
const failedBuild = (root) => {
  let printed = '';
  try { run('build.mjs', root, '--no-claude-md'); assert.fail('the build should have failed'); } catch (e) { assert.equal(e.status, 1); printed = e.stdout; }
  let result;
  try { run('build.mjs', root, '--no-claude-md', '--json'); } catch (e) { result = JSON.parse(e.stdout); }
  return { printed, result };
};

let shop, graph, output;
before(() => { shop = makeProject(CORNER_SHOP, { arch: CORNER_ARCH }); output = scanAndBuild(shop); graph = readGraph(shop); });
after(() => cleanup(shop));

test('a map with lanes: every node of ours carries its level and role, and its lane where it has one', () => {
  assert.equal(graph.meta.counts.unassigned, 0, output);
  const fields = Object.fromEntries(graph.nodes.map((n) => [n.id, [n.level, n.role, n.lane, n.kind]]));
  assert.deepEqual(fields, {
    shop: ['system', 'product', undefined, 'service'],
    'shop.start': ['domain', 'root', undefined, 'feature'],
    'shop.start.web': ['module', 'root', 'web', 'ui'],
    'shop.start.server': ['module', 'root', 'server', 'service'],
    'shop.orders': ['domain', 'product', undefined, 'feature'],
    'shop.orders.pages': ['module', 'product', 'web', 'ui'],
    'shop.orders.api': ['module', 'product', 'server', 'feature'],
    'shop.catalog': ['domain', 'product', 'server', 'service'],
    'shop.kit': ['domain', 'shared', undefined, 'library'],
    'shop.kit.money': ['module', 'shared', 'common', 'library'],
    tools: ['system', 'tooling', undefined, 'script'],
    bank: [undefined, undefined, undefined, 'external'],
  });
  // the external node has none of the three keys at all
  const bank = graph.nodes.find((n) => n.id === 'bank');
  for (const k of NODE_FIELDS) assert.ok(!(k in bank), `bank.${k}`);
});

test('a map with lanes: graph.meta.model lists the lanes in the order written', () => {
  assert.deepEqual(graph.meta.model, { lanes: LANES });
});

test('a map with lanes: the kind a node takes from its lane reaches the rest of the build', () => {
  // the server start file imports express and mounts the routes: a "service" by its lane, with its endpoint found
  assert.deepEqual(graph.routes.map((r) => `${r.m} ${r.p}`), ['GET /api/orders']);
  assert.match(output, /shop +\d+ files/);
  assert.doesNotMatch(output, /✗|error\(s\)|warning\(s\)/);
});

test('a map with lanes: query.mjs overview and show return level, lane and role', () => {
  const overview = query(shop, 'overview');
  assert.deepEqual(overview.lanes, [{ id: 'web', name: 'Website', kind: 'ui' }, { id: 'server', name: 'Server', kind: 'service' }, { id: 'common', name: 'Shared code', kind: 'library' }]);
  assert.deepEqual(overview.systems.map((s) => [s.id, s.level, s.role, s.lane]), [['n:shop', 'system', 'product', undefined], ['n:tools', 'system', 'tooling', undefined], ['n:bank', undefined, undefined, undefined]]);
  const pages = query(shop, 'show', 'shop.orders.pages');
  assert.deepEqual([pages.level, pages.lane, pages.role], ['module', 'web', 'product']);
  const orders = query(shop, 'show', 'n:shop.orders');
  assert.deepEqual([orders.level, orders.lane, orders.role], ['domain', undefined, 'product']);
  assert.deepEqual(orders.children.map((c) => [c.id, c.level, c.lane, c.role]), [['n:shop.orders.pages', 'module', 'web', 'product'], ['n:shop.orders.api', 'module', 'server', 'product']]);
  // the other end of a link says where it sits too
  const money = pages.dependsOn.find((d) => d.id === 'n:shop.kit.money');
  assert.deepEqual([money.level, money.lane, money.role], ['module', 'common', 'shared']);
  const bank = query(shop, 'show', 'bank');
  for (const k of NODE_FIELDS) assert.ok(!(k in bank), `bank.${k}`);
});

test('a map with lanes: the viewer puts level, lane and role into words for the tooltip and the board heading', () => {
  const html = fs.readFileSync(path.join(shop, 'floorplan', 'index.html'), 'utf8');
  const src = /\/\/ fp2: a node's level, lane and role in words[^\n]*\n(function modelWords\(n\) \{\n[\s\S]*?\n\}\n)/.exec(html)?.[1];
  assert.ok(src, 'modelWords is in the page');
  const modelWords = vm.runInNewContext(`${src};modelWords`, { G: graph });
  const node = (id) => graph.nodes.find((n) => n.id === id);
  assert.equal(modelWords(node('shop.kit.money')), 'Module · Shared code lane · shared role');
  assert.equal(modelWords(node('shop.orders')), 'Domain · product role');
  assert.equal(modelWords(node('tools')), 'System · tooling role');
  assert.equal(modelWords(node('bank')), '');
  assert.equal(modelWords(undefined), '', 'a card that is not a node has no model words');
  // both places use it, and escape what it returns
  assert.equal(html.match(/const model = modelWords\(i\.n\); \/\/ fp2/g)?.length, 2);
  assert.equal(html.match(/\$\{h\(model\)\}/g)?.length, 2);
});

test('a map with lanes: mistakes stop the build, each named in the report and in --json', () => {
  const root = makeProject(CORNER_SHOP, { arch: {
    ...CORNER_ARCH,
    nodes: CORNER_ARCH.nodes.map((n) => n.id === 'shop.catalog' ? { ...n, lane: 'servr' } : n.id === 'shop.kit.money' ? { ...n, lane: undefined, kind: 'library' } : n.id === 'shop.kit' ? { ...n, role: 'common' } : n),
  } });
  try {
    run('scan.mjs', root);
    const { printed, result } = failedBuild(root);
    // the catalog has no kind of its own, and its lane is misspelt: one error, at the lane
    const expected = [
      'nodes[7] ("shop.catalog").lane "servr" must be one of the declared lanes: web, server, common — did you mean "server"?',
      'nodes[8] ("shop.kit").role "common" must be one of product, shared, root, tooling',
      'nodes[9] ("shop.kit.money") owns files and has no smaller parts, so it needs a lane: one of web, server, common. (A node with the role "tooling" needs none.)',
    ];
    assert.deepEqual(result.errors, expected);
    assert.equal(result.ok, false);
    for (const e of expected) assert.ok(printed.includes(`  - ${e}`), e);
    assert.ok(!fs.existsSync(path.join(root, 'floorplan', 'graph.json')), 'nothing is written');
  } finally { cleanup(root); }
});

test('a map with lanes: a wrong "lanes" list is one error, not one for every node in a lane', () => {
  const root = makeProject(CORNER_SHOP, { arch: { ...CORNER_ARCH, lanes: { web: 'Website' } } });
  try {
    run('scan.mjs', root);
    assert.deepEqual(failedBuild(root).result.errors, ['lanes must be a non-empty array of { id, label, kind }']);
    // a node with neither a kind nor a lane is one error too, and it names both
    const arch = { ...CORNER_ARCH, nodes: CORNER_ARCH.nodes.map((n) => n.id === 'shop.kit' ? { ...n, kind: undefined } : n) };
    writeJson(path.join(root, 'floorplan', 'architecture.json'), arch);
    assert.deepEqual(failedBuild(root).result.errors, ['nodes[8] ("shop.kit") has no lane and no kind. Give it a lane (one of web, server, common), which supplies its kind, or a kind of its own (one of ui, service, worker, library, feature, data, config, test, script, infra, external).']);
  } finally { cleanup(root); }
});

test('a map with lanes: a secret-looking lane label is hidden like any other written text', () => {
  // put together here, like the made-up token in secrets.test.mjs, so nothing secret-looking is committed
  const key = 'ghp_' + 'aBcD' + '1e2F3g4H5i6J7k8L9m0N1o2P3q4R5s6T7u8V';
  const root = makeProject(CORNER_SHOP, { arch: { ...CORNER_ARCH, lanes: LANES.map((l) => l.id === 'server' ? { ...l, label: `Server ${key}` } : l) } });
  try {
    const out = scanAndBuild(root);
    const text = fs.readFileSync(path.join(root, 'floorplan', 'graph.json'), 'utf8');
    assert.ok(!text.includes(key), 'the value never reaches the map');
    assert.match(out, /secret-looking text in architecture\.json \(lanes\[1\]\.label\)/);
  } finally { cleanup(root); }
});

test('a map without lanes is built as before: the same keys on every node, and no meta.model', () => {
  const root = shopApp();
  try {
    scanAndBuild(root);
    const g = readGraph(root);
    assert.ok(!('model' in g.meta));
    for (const n of g.nodes) assert.deepEqual(Object.keys(n), ['id', 'parent', 'label', 'kind', 'summary', 'details', 'tags', 'paths', 'packages', 'hosts', 'stats'], n.id);
    const overview = query(root, 'overview');
    assert.ok(!('lanes' in overview));
    assert.deepEqual(Object.keys(overview.systems[0]), ['id', 'name', 'kind', 'description', 'modules']);
    assert.deepEqual(Object.keys(query(root, 'show', 'api')).filter((k) => NODE_FIELDS.includes(k)), []);
    // and one of the model's fields on such a map is a mistake the build names
    const arch = readJson(path.join(root, 'floorplan', 'architecture.json'));
    arch.nodes[1].lane = 'web';
    writeJson(path.join(root, 'floorplan', 'architecture.json'), arch);
    const { result } = failedBuild(root);
    assert.deepEqual(result.errors, ['nodes[1] ("web") has lane, but architecture.json declares no "lanes". Add "lanes" at the top level to use lane, role and level, or take it out.']);
  } finally { cleanup(root); }
});
