// fp2 1.2 (fork): lane and role bands in the viewer. On a map whose architecture.json declares "lanes", a
// board's cards sit in ordered columns, one per lane or per role, each under a bracket with its name.
// assets/model-ext.js decides which cards form which band, and viewer.html lays the board out and draws the
// brackets. A map without lanes must be laid out and labelled exactly as before.
//
// Three parts: the rules, tested on the function itself; a built map with lanes, where the page's own
// buildView, layout and drawColumns run in Node with the real layout engine; and a built map without lanes.
// Whether the engine keeps the bands apart on hard boards is fork-elk.test.mjs. Everything here is a made-up
// shop or tea room.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { SKILL, makeProject, scanAndBuild, readGraph, cleanup } from './helpers.mjs';

const { scriptBlocks } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));
const EXT_SRC = fs.readFileSync(path.join(SKILL, 'assets', 'model-ext.js'), 'utf8');
// model-ext.js is a plain script with no exports, like graph-query.js, so it is read and run the way
// serve.mjs runs the query code.
const { floorplanBands } = new Function(`${EXT_SRC}\nreturn { floorplanBands };`)();

const PARTITION = 'elk.partitioning.partition', CONSTRAINT = 'elk.layered.layering.layerConstraint';
const BAND_GRAPH_OPTIONS = { 'elk.partitioning.activate': 'true', 'elk.separateConnectedComponents': 'false', 'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST' };

// ---------- 1. the rules ----------

const LANES = [
  { id: 'web', label: 'Website', kind: 'ui' },
  { id: 'server', label: 'Server', kind: 'service' },
  { id: 'common', label: 'Shared code', kind: 'library' },
];
const META = { model: { lanes: LANES } };
// nodes as graph.json carries them on a map with lanes: ours have a level and a role, and a lane where one was written
const system = (id, role = 'product') => ({ id, kind: 'service', level: 'system', role });
const domain = (id, role = 'product', lane) => ({ id, kind: 'feature', level: 'domain', role, ...(lane ? { lane } : {}) });
const module = (id, lane, role = 'product') => ({ id, kind: 'feature', level: 'module', role, ...(lane ? { lane } : {}) });
const external = (id) => ({ id, kind: 'external' });
const UNASSIGNED = { id: 'unassigned', kind: 'misc' };
/**
 * The bands of a board. `cards` are nodes, or card ids as they are for cards that are not nodes ('f:web/a.js').
 * Card ids are 'n:<node id>', as in the viewer.
 */
function bandsOf(cards, { meta = META, container = 'n:shop' } = {}) {
  const byId = new Map(cards.filter((c) => typeof c === 'object').map((c) => [`n:${c.id}`, c]));
  return floorplanBands(meta, container, cards.map((c) => (typeof c === 'object' ? `n:${c.id}` : c)), (id) => byId.get(id));
}
/** A board's bands as rows of [label, ...card ids], left to right. */
const rows = (result) => result.bands.map((b) => [b.label, ...b.cards]);

test('by lane: a board of modules has one band per lane, in the order the lanes are declared', () => {
  // listed callee first, the way no board should end up
  const result = bandsOf([module('price-list', 'common'), module('order-requests', 'server'), module('order-pages', 'web'), module('menu-requests', 'server'), module('menu-board', 'web')]);
  assert.equal(result.key, 'lane');
  assert.deepEqual(rows(result), [['Website', 'n:order-pages', 'n:menu-board'], ['Server', 'n:order-requests', 'n:menu-requests'], ['Shared code', 'n:price-list']]);
  assert.deepEqual(result.bands.map((b) => [b.type, b.id, b.partition]), [['lane', 'web', 0], ['lane', 'server', 1], ['lane', 'common', 2]]);
});

test('by lane: cards with no lane come after the lanes, and external cards come last', () => {
  const result = bandsOf([
    external('card-processor'), 'f:shop/readme.js', module('seed-script', undefined, 'tooling'), module('order-pages', 'web'),
    module('old-job', 'not-a-lane'), UNASSIGNED, module('order-requests', 'server'), external('mail-relay'), 'd:shop|shop/notes',
  ]);
  assert.equal(result.key, 'lane');
  assert.deepEqual(rows(result), [
    ['Website', 'n:order-pages'],
    ['Server', 'n:order-requests'],
    // a module without a lane, one whose lane is not declared, the Unassigned card, and a file and a folder beside the modules
    ['No lane', 'f:shop/readme.js', 'n:seed-script', 'n:old-job', 'n:unassigned', 'd:shop|shop/notes'],
    ['External', 'n:card-processor', 'n:mail-relay'],
  ]);
  assert.deepEqual(result.bands.map((b) => [b.type, b.id, b.partition]), [['lane', 'web', 0], ['lane', 'server', 1], ['none', null, 3], ['external', null, 4]]);
});

test('by lane: a lane with no card on the board has no band, and the other bands keep their numbers', () => {
  const result = bandsOf([module('order-pages', 'web'), module('price-list', 'common')]);
  assert.deepEqual(result.bands.map((b) => [b.label, b.partition]), [['Website', 0], ['Shared code', 2]]);
  // a lane named like the two bands that are not lanes is still only a lane
  const odd = bandsOf([module('a', 'external'), module('b', 'none'), module('c'), external('d')], { meta: { model: { lanes: [{ id: 'external', label: 'Outer ring' }, { id: 'none', label: 'Nobody' }] } } });
  assert.deepEqual(rows(odd), [['Outer ring', 'n:a'], ['Nobody', 'n:b'], ['No lane', 'n:c'], ['External', 'n:d']]);
});

test('by role: a board of domains or systems goes root, product, shared, no role, external, tooling', () => {
  // a system's board: its domains
  const domains = bandsOf([domain('kit', 'shared'), domain('orders'), external('card-processor'), domain('scripts', 'tooling'), domain('start-up', 'root'), domain('menu'), 'f:shop/readme.js']);
  assert.equal(domains.key, 'role');
  assert.deepEqual(rows(domains), [
    ['Root', 'n:start-up'], ['Product', 'n:orders', 'n:menu'], ['Shared', 'n:kit'], ['No role', 'f:shop/readme.js'], ['External', 'n:card-processor'], ['Tooling', 'n:scripts'],
  ]);
  assert.deepEqual(domains.bands.map((b) => [b.type, b.id, b.partition]), [['role', 'root', 0], ['role', 'product', 1], ['role', 'shared', 2], ['none', null, 3], ['external', null, 4], ['role', 'tooling', 5]]);
  // the root board: the systems, the external services and the Unassigned card
  const systems = bandsOf([system('shop'), system('tools', 'tooling'), external('card-processor'), UNASSIGNED], { container: 'root' });
  assert.equal(systems.key, 'role');
  assert.deepEqual(rows(systems), [['Product', 'n:shop'], ['No role', 'n:unassigned'], ['External', 'n:card-processor'], ['Tooling', 'n:tools']]);
});

test('which key: by lane only when every card with a level is a module', () => {
  // a domain that owns files has a lane, and its board of domains still goes by role
  const collapsed = bandsOf([domain('orders'), domain('menu', 'product', 'server'), domain('kit', 'shared', 'common')]);
  assert.equal(collapsed.key, 'role');
  assert.deepEqual(rows(collapsed), [['Product', 'n:orders', 'n:menu'], ['Shared', 'n:kit']]);
  // modules beside a domain: by role, which every one of them has
  const mixed = bandsOf([module('order-pages', 'web'), domain('kit', 'shared'), module('seed-script', undefined, 'tooling')]);
  assert.equal(mixed.key, 'role');
  assert.deepEqual(rows(mixed), [['Product', 'n:order-pages'], ['Shared', 'n:kit'], ['Tooling', 'n:seed-script']]);
  // a small map whose top nodes were set to be modules: the root board goes by lane
  const flat = bandsOf([module('pages', 'web'), module('requests', 'server'), external('card-processor')], { container: 'root' });
  assert.equal(flat.key, 'lane');
  assert.deepEqual(rows(flat), [['Website', 'n:pages'], ['Server', 'n:requests'], ['External', 'n:card-processor']]);
  // files, external cards and the Unassigned card have no level, so they do not decide
  assert.equal(bandsOf([module('pages', 'web'), 'f:shop/readme.js', external('card-processor'), UNASSIGNED]).key, 'lane');
});

test('the layout options: the proven set for the board, and a partition and the NONE constraint for every card', () => {
  const cards = [module('order-pages', 'web'), module('order-requests', 'server'), module('seed-script'), external('card-processor'), 'f:shop/readme.js'];
  const result = bandsOf(cards);
  assert.deepEqual(result.graph, BAND_GRAPH_OPTIONS);
  assert.ok(result.card instanceof Map);
  assert.deepEqual([...result.card], [
    ['n:order-pages', { [PARTITION]: 0, [CONSTRAINT]: 'NONE' }],
    ['n:order-requests', { [PARTITION]: 1, [CONSTRAINT]: 'NONE' }],
    ['n:seed-script', { [PARTITION]: 3, [CONSTRAINT]: 'NONE' }],
    // an external card takes NONE like the rest: its band keeps it on the right, not the viewer's LAST
    ['n:card-processor', { [PARTITION]: 4, [CONSTRAINT]: 'NONE' }],
    ['f:shop/readme.js', { [PARTITION]: 3, [CONSTRAINT]: 'NONE' }],
  ]);
  // each card's partition is its band's, and no two cards share one options object
  for (const b of result.bands) for (const id of b.cards) assert.equal(result.card.get(id)[PARTITION], b.partition, id);
  assert.equal(new Set(result.card.values()).size, cards.length);
  // the same on a board that goes by role
  const byRole = bandsOf([domain('orders'), domain('scripts', 'tooling')]);
  assert.deepEqual(byRole.graph, BAND_GRAPH_OPTIONS);
  assert.deepEqual([...byRole.card], [['n:orders', { [PARTITION]: 1, [CONSTRAINT]: 'NONE' }], ['n:scripts', { [PARTITION]: 5, [CONSTRAINT]: 'NONE' }]]);
});

test('no bands: a map without lanes, a blueprint, an answer board, a board with nothing to band, or with one band', () => {
  const two = [module('order-pages', 'web'), module('order-requests', 'server')];
  assert.ok(bandsOf(two), 'the same cards have bands on a map with lanes');
  // the map declares no lanes: graph.meta has no model, whatever the nodes carry
  const nodeOf = (id) => two.find((n) => `n:${n.id}` === id);
  for (const meta of [{}, { model: {} }, { model: { lanes: 'web' } }, undefined, null]) assert.equal(floorplanBands(meta, 'n:shop', two.map((n) => `n:${n.id}`), nodeOf), null, JSON.stringify(meta));
  // a blueprint is drawn as before even if its architecture.json declares lanes
  assert.equal(bandsOf(two, { meta: { ...META, blueprint: { source: 'docs/prd.md' } } }), null);
  // the answer board, which also shows recent work and anything an add-on puts up
  assert.equal(bandsOf(two, { container: 'q:answer' }), null);
  assert.equal(bandsOf(two, { container: 'q:anything' }), null, 'any board made for a question, not a place on the map');
  // nothing to band: no card has a level
  assert.equal(bandsOf([]), null, 'an empty board');
  assert.equal(bandsOf(['f:web/orders/list.js', 'f:web/orders/form.js', 'd:orders|web/orders/parts']), null, 'a board of files and folders');
  assert.equal(bandsOf(['m:web/orders/list.js', 'r:0', 's:web/orders/list.js#0'], { container: 'f:web/orders/list.js' }), null, 'the inside of a file');
  assert.equal(bandsOf([external('card-processor'), external('mail-relay')]), null, 'external cards only');
  assert.equal(bandsOf([UNASSIGNED, external('card-processor')], { container: 'root' }), null, 'the Unassigned card and an external one');
  // one band: there is no order to keep
  assert.equal(bandsOf([module('order-pages', 'web'), module('menu-board', 'web')]), null, 'every module in one lane');
  assert.equal(bandsOf([module('seed-script'), module('old-job')]), null, 'no module has a lane');
  assert.equal(bandsOf([domain('orders'), domain('menu')]), null, 'every domain has the same role');
  assert.equal(bandsOf([system('shop')], { container: 'root' }), null, 'one system');
  // a second band is enough, whatever it holds
  assert.deepEqual(rows(bandsOf([module('order-pages', 'web'), external('card-processor')])), [['Website', 'n:order-pages'], ['External', 'n:card-processor']]);
  assert.deepEqual(rows(bandsOf([domain('orders'), 'f:shop/readme.js'])), [['Product', 'n:orders'], ['No role', 'f:shop/readme.js']]);
});

test('floorplanBands changes nothing it is given, and gives the same answer every time', () => {
  const freeze = (o) => { if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
  const cards = [module('order-pages', 'web'), domain('kit', 'shared'), external('card-processor'), UNASSIGNED].map(freeze);
  const byId = new Map(cards.map((c) => [`n:${c.id}`, c]));
  const args = [freeze({ model: { lanes: LANES.map((l) => ({ ...l })) } }), 'root', Object.freeze(cards.map((c) => `n:${c.id}`)), (id) => byId.get(id)];
  const first = floorplanBands(...args), second = floorplanBands(...args);
  assert.deepEqual(first, second);
  assert.notEqual(first.card, second.card);
  assert.deepEqual(rows(first), [['Product', 'n:order-pages'], ['Shared', 'n:kit'], ['No role', 'n:unassigned'], ['External', 'n:card-processor']]);
});

test('model-ext.js is a plain script: no imports or exports, no page, and one name of its own', () => {
  const context = {};
  vm.runInNewContext(EXT_SRC, context);
  assert.deepEqual(Object.keys(context), ['floorplanBands'], 'it adds one function to the page and to query.mjs');
  // nothing else at the top level, where a second const of the same name would stop the page's script
  assert.deepEqual(EXT_SRC.split('\n').filter((line) => /^\S/.test(line) && !/^(\/\/|function floorplanBands\(|\}$)/.test(line)), []);
  const code = EXT_SRC.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /\b(document|window|globalThis|require|import|export|fetch|eval)\b/);
  // serve.mjs drops every line that starts with "import " from the query code before it runs it
  assert.doesNotMatch(EXT_SRC, /^import /m);
});

// ---------- 2. a built map with lanes ----------

const TEA_ROOM = {
  'package.json': JSON.stringify({ name: 'tea-room', type: 'module', dependencies: { express: '^4.19.0', 'card-pay': '^1.0.0' } }),
  'web/main.js': `import { listOrders } from './orders/list.js';\nimport { showMenu } from './menu/board.js';\nlistOrders();\nshowMenu();\n`,
  'web/orders/list.js': `import { asMoney } from '../../common/money.js';\n/** Shows every order. */\nexport const listOrders = () => fetch('/api/orders').then((r) => r.json()).then((o) => o.map((x) => asMoney(x.total)));\n`,
  'web/menu/board.js': `import { asMoney } from '../../common/money.js';\n/** Shows the menu. */\nexport const showMenu = () => fetch('/api/menu').then((r) => r.json()).then((m) => m.map((x) => asMoney(x.price)));\n`,
  'server/main.js': `import express from 'express';\nimport orders from './orders/routes.js';\nimport menu from './menu/routes.js';\nconst app = express();\napp.use('/api', orders);\napp.use('/api', menu);\napp.listen(3000);\n`,
  'server/orders/routes.js': `import { Router } from 'express';\nimport { charge } from 'card-pay';\nimport { asMoney } from '../../common/money.js';\nimport { today } from '../../common/dates.js';\nimport { items } from '../menu/items.js';\nconst router = Router();\nrouter.get('/orders', async (req, res) => { res.json([{ total: asMoney(5), on: today(), of: items().length, paid: !!charge }]); });\nexport default router;\n`,
  'server/menu/routes.js': `import { Router } from 'express';\nimport { items } from './items.js';\nconst router = Router();\nrouter.get('/menu', async (req, res) => { res.json(items()); });\nexport default router;\n`,
  'server/menu/items.js': `/** Everything on the menu. */\nexport const items = () => [{ name: 'tea', price: 250 }, { name: 'scone', price: 300 }];\n`,
  'common/money.js': `/** Pence as pounds and pence. */\nexport const asMoney = (pence) => (pence / 100).toFixed(2);\n`,
  'common/dates.js': `/** Today as text. */\nexport const today = () => new Date().toISOString().slice(0, 10);\n`,
  'scripts/seed.js': `import { items } from '../server/menu/items.js';\nconsole.log('seeding', items().length);\n`,
  'notes/old.js': `export const old = 1;\n`,
};
const RLO = '\u202E';
// a lane label is text someone wrote: this one carries markup and a character that reorders what follows it
const HOSTILE_LABEL = `Shared <img src=x onerror=alert(1)>${RLO}code`;
const TEA_LANES = [{ id: 'web', label: 'Website', kind: 'ui' }, { id: 'server', label: 'Server', kind: 'service' }, { id: 'common', label: HOSTILE_LABEL, kind: 'library' }];
const TEA_ARCH = {
  project: { name: 'Tea room', summary: 'A made-up tea room.' },
  lanes: TEA_LANES,
  nodes: [
    { id: 'room', label: 'Tea room', kind: 'service', summary: 'The whole tea room.' },
    { id: 'room.start', parent: 'room', label: 'Starting up', kind: 'feature', role: 'root', summary: 'Where each side starts.' },
    { id: 'room.start.web', parent: 'room.start', label: 'Website start', lane: 'web', summary: 'Starts the website.', paths: ['web/main.js'] },
    { id: 'room.start.server', parent: 'room.start', label: 'Server start', lane: 'server', summary: 'Starts the server.', paths: ['server/main.js'] },
    { id: 'room.orders', parent: 'room', label: 'Orders', kind: 'feature', summary: 'Taking and listing orders.' },
    { id: 'room.orders.pages', parent: 'room.orders', label: 'Order pages', lane: 'web', summary: 'The order pages.', paths: ['web/orders/**'] },
    { id: 'room.orders.api', parent: 'room.orders', label: 'Order requests', lane: 'server', summary: 'Answers order requests.', paths: ['server/orders/**'] },
    { id: 'room.menu', parent: 'room', label: 'Menu', kind: 'feature', summary: 'What is on the menu.' },
    { id: 'room.menu.board', parent: 'room.menu', label: 'Menu board', lane: 'web', summary: 'Shows the menu.', paths: ['web/menu/**'] },
    { id: 'room.menu.api', parent: 'room.menu', label: 'Menu requests', lane: 'server', summary: 'Answers menu requests.', paths: ['server/menu/**'] },
    { id: 'room.menu.prices', parent: 'room.menu', label: 'Prices', lane: 'common', summary: 'Prices as text.', paths: ['common/money.js'] },
    { id: 'room.kit', parent: 'room', label: 'Kit', kind: 'library', role: 'shared', summary: 'Helpers every side uses.' },
    { id: 'room.kit.dates', parent: 'room.kit', label: 'Dates', lane: 'common', summary: 'Dates as text.', paths: ['common/dates.js'] },
    { id: 'room.kit.clock', parent: 'room.kit', label: 'Clock', lane: 'common', summary: 'Nothing yet.' },
    { id: 'tools', label: 'Tools', kind: 'script', role: 'tooling', summary: 'Scripts for the people who run the tea room.', paths: ['scripts/**'] },
    { id: 'bank', label: 'Bank', kind: 'external', summary: 'Takes the payments.', packages: ['card-pay'] },
  ],
};
// the same tea room cut the upstream way: no lanes, so no level, role or lane on any node
const PLAIN_ARCH = {
  project: TEA_ARCH.project,
  nodes: [
    { id: 'room', label: 'Tea room', kind: 'service', summary: 'The whole tea room.' },
    { id: 'room.web', parent: 'room', label: 'Website', kind: 'ui', summary: 'The pages.', paths: ['web/**'] },
    { id: 'room.server', parent: 'room', label: 'Server', kind: 'service', summary: 'Answers requests.', paths: ['server/**'] },
    { id: 'room.common', parent: 'room', label: 'Shared code', kind: 'library', summary: 'Helpers every side uses.', paths: ['common/**'] },
    { id: 'tools', label: 'Tools', kind: 'script', summary: 'Scripts for the people who run the tea room.', paths: ['scripts/**'] },
    { id: 'bank', label: 'Bank', kind: 'external', summary: 'Takes the payments.', packages: ['card-pay'] },
  ],
};

/** The graph options layout() in viewer.html always sends, read from the source so this follows upstream. */
function viewerOptions() {
  const src = fs.readFileSync(path.join(SKILL, 'assets', 'viewer.html'), 'utf8');
  const fn = src.slice(src.indexOf('async function layout(view)'));
  const block = /layoutOptions: \{\s*('elk\.algorithm'[\s\S]*?)\}/.exec(fn)?.[1] || '';
  return Object.fromEntries([...block.matchAll(/'([^']+)': '([^']*)'/g)].map((m) => [m[1], m[2]]));
}
const VIEWER_OPTIONS = viewerOptions();

/**
 * Runs a built map's own code in Node: the lookup script (which carries model-ext.js), then the page's model,
 * buildView, layout and drawColumns, cut out of index.html. The layout engine is the real one. Only the
 * browser is stood in for: text width, storage, and the SVG elements, which are recorded and not drawn.
 * Returns the page's functions, plus `sent` (what layout() handed the engine) and `drawn` (the elements made).
 */
function openPage(root) {
  const html = fs.readFileSync(path.join(root, 'floorplan', 'index.html'), 'utf8');
  const G = readGraph(root);
  const scripts = scriptBlocks(html).map((b) => b.body);
  const query = scripts.find((s) => s.includes('function createGraphQuery('));
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `the page has "${from}"`); return html.slice(a, b); };
  const text = cut('const h = (s) =>', '// ---------- when the browser says no');
  const model = cut('// ======================= model =======================', '// ======================= render =======================');
  const columns = `${cut('function drawColumns(g, view, res) {', '\n}\n')}\n}\n`;
  const sent = [], drawn = [];
  const engine = new ELK();
  const browser = {
    G, KINDS: [...new Set(G.links.map((l) => l.k))], technical: () => true,
    store: { get: (key, fallback) => fallback, set() {} },
    document: { body: { classList: { toggle() {} } }, createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: String(s).length * 7 }) }) }) },
    dirname: (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''), plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`,
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)), symIcon: () => 'function',
    elk: { layout: (graph) => { sent.push(structuredClone(graph)); return engine.layout(graph); } },
    // an element takes attributes and text; anything written to it as HTML fails the test
    el: (tag, attrs) => { const e = { tag, attrs, textContent: '', set innerHTML(v) { assert.fail(`${tag} was given HTML: ${v}`); } }; drawn.push(e); return e; },
  };
  const names = Object.keys(browser);
  const page = new Function(...names, `${query}\nreturn (function () { 'use strict';\n${text}\n${model}\n${columns}\nreturn { buildView, layout, drawColumns, bandsOf, state, kids, drillable, info, floorplanBands }; })();`)(...names.map((n) => browser[n]));
  return { ...page, G, html, scripts, query, sent, drawn };
}

/** Opens one board the way render() does. Returns its view, what the engine was sent, each card's box, and the brackets drawn. */
async function openBoard(page, container) {
  page.state.container = container;
  page.sent.length = 0; page.drawn.length = 0;
  const view = page.buildView(container);
  const res = await page.layout(view);
  page.drawColumns({}, view, res);
  assert.equal(page.sent.length, 1, 'one layout');
  const paths = page.drawn.filter((e) => e.tag === 'path'), texts = page.drawn.filter((e) => e.tag === 'text');
  assert.deepEqual(page.drawn.map((e) => e.tag), paths.flatMap(() => ['path', 'text']), 'a bracket is a line and its label');
  // the line runs M<x0>,<y> ... H<x1 - 4> q4,0 4,4 v5: its two ends are the bracket's span
  const brackets = paths.map((p, i) => ({ label: texts[i].textContent, x0: Number(/^M(-?[\d.]+),/.exec(p.attrs.d)[1]), x1: Number(/H(-?[\d.]+) q4,0 4,4 v5$/.exec(p.attrs.d)[1]) + 4 }));
  return { view, sent: page.sent[0], boxes: new Map(res.children.map((c) => [c.id, c])), links: res.edges || [], brackets };
}
const labels = (board) => board.brackets.map((b) => b.label);
const optionsOf = (board, id) => board.sent.children.find((c) => c.id === id).layoutOptions;
/**
 * For a board with bands: checks that the brackets run left to right without touching, one per band between
 * the two for connectors, and that every card sits under its own band's bracket.
 */
function assertUnderBrackets(page, board) {
  const { brackets, boxes, view } = board;
  const banded = page.bandsOf(view);
  assert.ok(banded, 'the board has bands');
  const shown = (label) => label.replace(RLO, '[U+202E]');
  const sides = ['in', 'out'].filter((side) => view.connectors.some((c) => c.side === side));
  assert.deepEqual(brackets.map((b) => b.label), [...(sides.includes('in') ? ['Used by'] : []), ...banded.bands.map((b) => shown(b.label)), ...(sides.includes('out') ? ['Uses'] : [])]);
  for (let i = 1; i < brackets.length; i++) assert.ok(brackets[i - 1].x1 < brackets[i].x0, `"${brackets[i - 1].label}" ends before "${brackets[i].label}" starts`);
  const under = (id, label) => { const box = boxes.get(id), bracket = brackets.find((b) => b.label === label); assert.ok(box.x >= bracket.x0 && box.x + box.width <= bracket.x1, `${id} sits under "${label}"`); };
  // a band's label is unique on these boards, and so are the two connector labels
  for (const band of banded.bands) for (const id of band.cards) under(id, shown(band.label));
  for (const c of view.connectors) under(c.id, c.side === 'in' ? 'Used by' : 'Uses');
}
/** Every board someone can open: the root, and each card that opens. */
const boardsOf = (page) => ['root', ...[...page.kids.keys()].filter((k) => k !== 'root' && page.drillable(k))];

let room, roomPage, roomOutput;
before(() => { room = makeProject(TEA_ROOM, { arch: TEA_ARCH }); roomOutput = scanAndBuild(room); roomPage = openPage(room); });
after(() => cleanup(room));

test('a map with lanes: the page and query.mjs carry the band code, and every script in the page still parses', () => {
  assert.doesNotMatch(roomOutput, /✗|error\(s\)/);
  // once in the page, in the lookup script, after the lookups
  assert.equal(roomPage.html.split('function floorplanBands(').length - 1, 1);
  assert.ok(roomPage.query.indexOf('function floorplanBands(') > roomPage.query.indexOf('function floorplanAskInstructions('));
  for (const body of roomPage.scripts) assert.doesNotThrow(() => new vm.Script(body), 'an inline script');
  assert.equal(roomPage.scripts.filter((s) => s.includes('floorplanBands(')).length, 2, 'the lookup script declares it and the viewer calls it');
  // query.mjs: the same code ahead of the command line part, and the command line still answers
  const query = fs.readFileSync(path.join(room, 'floorplan', 'query.mjs'), 'utf8');
  const [core] = query.split('// ---- cli ----');
  assert.ok(core.includes(EXT_SRC), 'query.mjs carries model-ext.js as it is');
  // serve.mjs loads the lookups from that part of the file like this
  const loaded = new Function(`${core.replace(/^import .*$/gm, '')}; return { createGraphQuery, floorplanAskInstructions, floorplanBands };`)();
  assert.equal(typeof loaded.createGraphQuery, 'function');
  assert.equal(typeof loaded.floorplanBands, 'function');
  const overview = JSON.parse(execFileSync(process.execPath, [path.join(room, 'floorplan', 'query.mjs'), 'overview'], { encoding: 'utf8' }));
  assert.deepEqual(overview.lanes.map((l) => l.id), ['web', 'server', 'common']);
});

test('a map with lanes: the root board goes by role and gets brackets, with no outside connections at all', async () => {
  const board = await openBoard(roomPage, 'root');
  assert.deepEqual(board.view.visible, ['n:room', 'n:tools', 'n:bank', 'n:unassigned']);
  assert.deepEqual(board.view.connectors, []);
  assert.deepEqual(labels(board), ['Product', 'No role', 'External', 'Tooling']);
  assertUnderBrackets(roomPage, board);
  assert.deepEqual(board.sent.layoutOptions, { ...VIEWER_OPTIONS, ...BAND_GRAPH_OPTIONS });
  assert.deepEqual(board.sent.children.map((c) => [c.id, c.layoutOptions]), [
    ['n:room', { [PARTITION]: 1, [CONSTRAINT]: 'NONE' }],
    ['n:tools', { [PARTITION]: 5, [CONSTRAINT]: 'NONE' }],
    ['n:bank', { [PARTITION]: 4, [CONSTRAINT]: 'NONE' }],
    ['n:unassigned', { [PARTITION]: 3, [CONSTRAINT]: 'NONE' }],
  ]);
});

test('a map with lanes: a system\'s board goes by role, between the Used by and Uses brackets', async () => {
  const board = await openBoard(roomPage, 'n:room');
  assert.deepEqual(board.view.visible, ['n:room.start', 'n:room.orders', 'n:room.menu', 'n:room.kit']);
  assert.deepEqual(board.view.connectors.map((c) => c.id).sort(), ['x:in:n:tools', 'x:out:n:bank']);
  // one bracket per band where "Inside Tea room" was
  assert.deepEqual(labels(board), ['Used by', 'Root', 'Product', 'Shared', 'Uses']);
  assertUnderBrackets(roomPage, board);
  assert.deepEqual(board.sent.layoutOptions, { ...VIEWER_OPTIONS, ...BAND_GRAPH_OPTIONS });
  assert.deepEqual(optionsOf(board, 'n:room.start'), { [PARTITION]: 0, [CONSTRAINT]: 'NONE' });
  assert.deepEqual(optionsOf(board, 'n:room.kit'), { [PARTITION]: 2, [CONSTRAINT]: 'NONE' });
  // connectors keep what they always had, and no partition
  assert.deepEqual(optionsOf(board, 'x:in:n:tools'), { [CONSTRAINT]: 'FIRST_SEPARATE' });
  assert.deepEqual(optionsOf(board, 'x:out:n:bank'), { [CONSTRAINT]: 'LAST_SEPARATE' });
});

test('a map with lanes: a domain\'s board goes by lane, and a lane label reaches the page as text', async () => {
  const board = await openBoard(roomPage, 'n:room.menu');
  assert.deepEqual(board.view.visible, ['n:room.menu.board', 'n:room.menu.api', 'n:room.menu.prices']);
  // the label is shown with its markup as plain characters and its hidden character marked; openBoard fails if any of it is written as HTML
  assert.deepEqual(labels(board), ['Used by', 'Website', 'Server', 'Shared <img src=x onerror=alert(1)>[U+202E]code']);
  assertUnderBrackets(roomPage, board);
  assert.deepEqual(board.sent.layoutOptions, { ...VIEWER_OPTIONS, ...BAND_GRAPH_OPTIONS });
  assert.deepEqual(board.view.visible.map((id) => optionsOf(board, id)[PARTITION]), [0, 1, 2]);
  // a board with no Used by side either: only the band brackets
  const start = await openBoard(roomPage, 'n:room.start');
  assert.deepEqual(labels(start), ['Website', 'Server', 'Uses']);
  assertUnderBrackets(roomPage, start);
});

test('a map with lanes: boards without bands are sent what they always were', async () => {
  // one band: both of Kit's modules are in the same lane
  const kit = await openBoard(roomPage, 'n:room.kit');
  assert.deepEqual(kit.view.visible, ['n:room.kit.dates', 'n:room.kit.clock']);
  assert.equal(roomPage.bandsOf(kit.view), null);
  assert.deepEqual(kit.sent.layoutOptions, VIEWER_OPTIONS);
  for (const id of kit.view.visible) assert.equal(optionsOf(kit, id), undefined, id);
  assert.deepEqual(labels(kit), ['Used by', 'Inside Kit']);
  // a module's board is its files
  const files = await openBoard(roomPage, 'n:room.orders.api');
  assert.equal(roomPage.bandsOf(files.view), null);
  assert.deepEqual(files.sent.layoutOptions, VIEWER_OPTIONS);
  assert.deepEqual(labels(files), ['Used by', 'Inside Order requests', 'Uses']);
  // an answer board, here with cards from two lanes and an external service: the external card keeps LAST
  roomPage.state.answer = { title: 'How is an order paid?', items: ['n:room.orders.pages', 'n:room.orders.api', 'n:bank'].map((id) => ({ id, note: '' })) };
  const answer = await openBoard(roomPage, 'q:answer');
  assert.equal(roomPage.bandsOf(answer.view), null);
  assert.deepEqual(answer.sent.layoutOptions, VIEWER_OPTIONS);
  assert.deepEqual(answer.sent.children.map((c) => [c.id, c.layoutOptions]), [['n:room.orders.pages', undefined], ['n:room.orders.api', undefined], ['n:bank', { [CONSTRAINT]: 'LAST' }]]);
  assert.deepEqual(labels(answer), []);
});

test('a map with lanes: every board that opens lays out, bands in order under their brackets', async () => {
  let banded = 0;
  for (const container of boardsOf(roomPage)) {
    const board = await openBoard(roomPage, container);
    // draw() leaves out a link the engine gave no route
    assert.deepEqual([board.links.length, board.links.filter((l) => !l.sections?.[0]).length], [board.view.edges.length, 0], `${container}: every link has a route`);
    const bands = roomPage.bandsOf(board.view);
    if (!bands) { assert.deepEqual(board.sent.layoutOptions, VIEWER_OPTIONS, container); continue; }
    assert.deepEqual(board.sent.layoutOptions, { ...VIEWER_OPTIONS, ...BAND_GRAPH_OPTIONS }, container);
    assertUnderBrackets(roomPage, board);
    banded++;
  }
  assert.equal(banded, 5, 'the root, the system and its three domains with more than one band');
});

// ---------- 3. a built map without lanes ----------

test('a map without lanes: every board is sent the upstream options and gets the upstream brackets', async () => {
  const root = makeProject(TEA_ROOM, { arch: PLAIN_ARCH });
  try {
    scanAndBuild(root);
    const page = openPage(root);
    assert.equal(page.G.meta.model, undefined);
    assert.ok(Object.keys(VIEWER_OPTIONS).length >= 10 && VIEWER_OPTIONS['elk.separateConnectedComponents'] === 'true', 'the options layout() always sends were read from viewer.html');
    const seen = { boards: 0, external: 0, connectors: 0, brackets: 0 };
    for (const container of boardsOf(page)) {
      const board = await openBoard(page, container);
      assert.equal(page.bandsOf(board.view), null, container);
      // the graph options are the ones in layout() and nothing more
      assert.deepEqual(board.sent.layoutOptions, VIEWER_OPTIONS, container);
      // per card: LAST on an external card, the two connector constraints, and nothing at all on any other card
      for (const child of board.sent.children) {
        const connector = board.view.connectors.find((c) => c.id === child.id);
        const isExternal = child.id.startsWith('n:') && page.G.nodes.find((n) => `n:${n.id}` === child.id).kind === 'external';
        if (connector) assert.deepEqual(child.layoutOptions, { [CONSTRAINT]: connector.side === 'in' ? 'FIRST_SEPARATE' : 'LAST_SEPARATE' }, child.id);
        else if (isExternal) { assert.deepEqual(child.layoutOptions, { [CONSTRAINT]: 'LAST' }, child.id); seen.external++; }
        else assert.ok(!('layoutOptions' in child), `${child.id} has no layout options`);
      }
      // brackets: none at the root or without outside connections, else Used by, Inside <the board>, Uses
      const sides = ['in', 'out'].filter((side) => board.view.connectors.some((c) => c.side === side));
      const expected = container === 'root' || !sides.length ? [] : [...(sides.includes('in') ? ['Used by'] : []), `Inside ${page.info(container).name}`, ...(sides.includes('out') ? ['Uses'] : [])];
      assert.deepEqual(labels(board), expected, container);
      seen.boards++; seen.brackets += board.brackets.length;
      if (board.view.connectors.length) seen.connectors++;
    }
    assert.ok(seen.boards >= 10 && seen.external >= 1 && seen.connectors >= 5 && seen.brackets >= 10, JSON.stringify(seen));
    // the root board has the external card and the Unassigned card, and still no brackets
    const top = await openBoard(page, 'root');
    assert.deepEqual(top.view.visible, ['n:room', 'n:tools', 'n:bank', 'n:unassigned']);
    assert.deepEqual(labels(top), []);
  } finally { cleanup(root); }
});
