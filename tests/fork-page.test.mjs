// fp2 (fork): moving about the page on a map with lanes, and text that would break it. What has no card of its own (a
// test file, the function behind an endpoint) leads to the card that stands for it; the search puts what others can
// reach first; and names, titles and file text made to break the page stay text on every board and panel that shows
// declarations and call links. Everything here is a made-up bakery.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lib, makeProject, run, scanAndBuild, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';
import { openPage } from './fork-page.mjs';

const { CALLS_SCHEMA, hashOf } = await lib('graph-calls.mjs');
const { LEAVES_VERSION } = await lib('leaves.mjs');

const LANES = [{ id: 'server', label: 'Server', kind: 'service' }];
const archOf = (extra = '') => ({
  project: { name: `Bakery${extra}`, summary: `Bread.${extra}` }, lanes: LANES,
  nodes: [
    { id: 'shop', label: `Shop${extra}`, kind: 'service', summary: 'All of it.' },
    { id: 'shop.oven', parent: 'shop', label: `Oven${extra}`, lane: 'server', summary: `Bakes.${extra}`, paths: ['oven/**'] },
    { id: 'shop.till', parent: 'shop', label: `Till${extra}`, lane: 'server', summary: 'Sells.', paths: ['till/**'] },
  ],
});
/** Puts call links on a map, as calls.mjs would: `links` is [from path, from name, to path, to name, count]. */
function linkUp(root, links) {
  const at = (p, name) => { const i = readGraph(root).files.find((f) => f.p === p).s.findIndex((s) => s[0] === name); assert.ok(i >= 0, `${p} has ${name}`); return i; };
  const paths = readGraph(root).files.map((f) => f.p).filter((p) => p.endsWith('.ts'));
  writeJson(path.join(root, 'floorplan', '.cache', 'calls.json'), {
    schema: CALLS_SCHEMA, at: '2026-01-01T00:00:00.000Z', leaves: LEAVES_VERSION, indexer: { name: 'by-hand', version: '1' }, projects: [], files: paths.map((p) => [p, hashOf(root, p)]), others: [], imports: [], unclear: [],
    links: links.map(([a, i, b, j, n]) => [a, at(a, i), b, at(b, j), n]),
  });
  run('build.mjs', root, '--no-claude-md');
}

// ---------- the bakery ----------
const FILES = {
  'package.json': JSON.stringify({ name: 'bakery', type: 'module' }),
  'till/routes.ts': "import { createServer } from 'node:http';\nimport { bake } from '../oven/bake';\nexport function listBread(req, res) { res.end(bake()); }\nfunction sellBread(req, res) { res.end(); }\nconst routes = {\n  'GET /bread': listBread,\n  'POST /bread': sellBread,\n};\ncreateServer((req, res) => routes[`${req.method} ${req.url}`](req, res));\n",
  'oven/bake.ts': 'export function bake() { return knead(); }\nfunction knead() { return heat; }\nconst heat = 200;\nexport type Dough = string;\nclass Rack { bakeAll() { return bake(); } }\nvoid Rack;\n',
  'oven/bake.test.ts': "import { test } from 'node:test';\nimport { bake } from './bake';\ntest('bakes a loaf', () => { bake(); });\n",
};
const TEST = 's:oven/bake.test.ts#0', HANDLER = 's:till/routes.ts#0';
let shop, G;
before(() => {
  shop = makeProject(FILES, { arch: archOf() });
  scanAndBuild(shop);
  linkUp(shop, [['till/routes.ts', 'listBread', 'oven/bake.ts', 'bake', 1], ['oven/bake.ts', 'bake', 'oven/bake.ts', 'knead', 1], ['oven/bake.test.ts', 'bakes a loaf', 'oven/bake.ts', 'bake', 1]]);
  G = readGraph(shop);
});
after(() => cleanup(shop));

test('a "Called from" row for the function behind an endpoint leads to the endpoint’s card', () => {
  assert.deepEqual([G.routes[0].h, G.files.find((f) => f.p === 'till/routes.ts').s[0][0]], ['listBread', 'listBread']);
  const page = openPage(shop), [, calls] = page.sections('s:oven/bake.ts#0');
  assert.ok(calls.html.includes(`data-go="${HANDLER}"`));
  assert.ok(!page.parentOf.has(HANDLER), 'it has no card of its own');
  page.reveal(HANDLER);
  const [[to, how]] = page.went;
  assert.deepEqual([to, how.select], ['f:till/routes.ts', HANDLER], 'the board with the card, and the panel of the function');
  const flashed = [], card = { getBBox() {}, classList: { add: (...c) => flashed.push(...c), remove() {} } };
  page.state.chipEls = new Map([['r:0', card]]);
  how.after();
  assert.deepEqual([flashed, page.went.at(-1)], [['flash'], ['center', 'r:0']]);
  page.state.selected = HANDLER; page.state.edgeEls = new Map();
  page.applySelection();
  assert.deepEqual(flashed, ['flash', 'sel', 'hl']);
});

test('a test and its file lead to the card of the module that owns them, and a reload keeps them selected', () => {
  const page = openPage(shop);
  for (const id of [TEST, 'f:oven/bake.test.ts']) {
    page.went.length = 0; page.reveal(id);
    assert.deepEqual([page.went[0][0], page.went[0][1].select], ['n:shop', id]);
    page.state.container = 'f:oven/bake.ts';
    assert.match(page.itemPanel(id), /Show on map/);
    page.state.container = 'n:shop';
    assert.doesNotMatch(page.itemPanel(id), /Show on map/, 'already on that board');
    const at = (s) => openPage(shop, { hash: `#v=f%3Aoven%2Fbake.ts&s=${encodeURIComponent(s)}` }).readHash();
    assert.deepEqual(at(id), { v: 'f:oven/bake.ts', s: id });
    assert.equal(at('s:oven/gone.test.ts#0').s, null);
  }
  // an answer's board can have a card for the test file itself
  const marked = [], card = (id) => ({ classList: { add: () => marked.push(id), remove() {} } });
  Object.assign(page.state, { selected: 'f:oven/bake.test.ts', edgeEls: new Map(), chipEls: new Map([['f:oven/bake.test.ts', card('test')], ['n:shop.oven', card('module')]]) });
  page.applySelection();
  assert.deepEqual(marked, ['test']);
});

test('the search: what is not exported comes after modules, files, endpoints and exports that match as well, and says what it is', () => {
  const page = openPage(shop), rows = (q) => [...page.search(q).matchAll(/<div class="rn">([^<]*)<\/div>.*?<span class="rk">([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(rows('bake').slice(0, 2), ['Bake file', 'bake function']);
  const all = rows('oven'), last = all.findLastIndex((x) => / (file|service|route)$/.test(x) || /^(bake|Dough) /.test(x)), first = all.findIndex((x) => /^(knead|heat|Rack)/.test(x));
  assert.ok(first > last && last > 0, all.join(', '));
  assert.ok(all.includes('heat const') && all.includes('Dough type'));
  assert.equal(rows('knead')[0], 'knead function', 'its own name still finds it first');
});

// ---------- text that would break the page ----------
const RLO = String.fromCharCode(0x202e), LS = String.fromCharCode(0x2028);
const BAD = `<img src=x onerror=alert(1)></pre><script>alert(2)</script><!--`, ODD = "[[ref]]{{tpl}}${x}&'b";
const HOSTILE = `oven/${ODD}${process.platform === 'win32' ? '' : `<img src=x>"${RLO}`}.ts`, HOSTILE_TEST = HOSTILE.replace(/\.ts$/, '.test.ts');
/** No tag, comment or reordering character of ours, wherever it is. */
const clean = (html, what) => {
  assert.ok(typeof html === 'string' && html.length > 20, what);
  assert.doesNotMatch(html, /<img|<script|<!--|onerror=alert\(1\)>/i, what);
  assert.ok(![RLO, LS].some((c) => html.replace(/data-[\w-]+="[^"]*"/g, '').includes(c)), `${what}: ids in attributes stay exact, the rest is shown`);
  for (const [tag] of html.matchAll(/<[a-z][^>]*>/gi)) assert.doesNotMatch(tag.replace(/"[^"]*"/g, '""'), /\son\w+=|'/i, `${what}: ${tag}`);
};

test('hostile file text, file names, declarations, test titles and call lines stay text on a map with lanes', async () => {
  const src = [`// ${BAD}${RLO}`, 'export class Rack {', `  '${BAD}${RLO}'() { return this['b${BAD}'](); }`, `  'b${BAD}'() { return 1; }`, '}', 'export function run() { return new Rack(); }', ''].join('\n');
  const root = makeProject({
    ...FILES, [HOSTILE]: src, [HOSTILE_TEST]: `import { test } from 'node:test';\ntest('bakes ${BAD}${RLO}', () => {});\n`,
    'till/sell.ts': `export class Sale { '${BAD}'() { return 1; } }\n`,
  }, { arch: archOf(` ${BAD}`) });
  try {
    scanAndBuild(root);
    const rack = `Rack.${BAD}${RLO}`, other = `Rack.b${BAD}`, sale = `Sale.${BAD}`, title = `bakes ${BAD}${RLO}`;
    linkUp(root, [[HOSTILE, rack, HOSTILE, other, 3], ['till/sell.ts', sale, HOSTILE, other, 2], [HOSTILE, 'run', 'till/sell.ts', sale, 1], [HOSTILE_TEST, title, HOSTILE, other, 1], ['till/routes.ts', 'listBread', HOSTILE, 'run', 1]]);
    const g = readGraph(root), id = (p, n) => `s:${p}#${g.files.find((f) => f.p === p).s.findIndex((s) => s[0] === n)}`;
    assert.equal(g.calls.length, 5);
    // the page's data is the graph, whole
    const html = fs.readFileSync(path.join(root, 'floorplan', 'index.html'), 'utf8'), from = html.indexOf('window.FLOORPLAN = ') + 'window.FLOORPLAN = '.length, data = html.slice(from, html.indexOf('</script>', from));
    assert.deepEqual(JSON.parse(data.slice(0, data.lastIndexOf(';'))), g);
    assert.doesNotMatch(data, /[<>&]/);

    const lines = src.split('\n').slice(0, -1);
    const page = openPage(root, { reply: () => new Response(JSON.stringify({ path: HOSTILE, from: 1, to: lines.length, total: lines.length, lines, cut: false, long: 0, changed: true })) });
    const view = await page.board(`f:${HOSTILE}`), calls = view.edges.filter((e) => e.k === 'call');
    assert.ok(calls.some((e) => e.w === 3) && calls.some((e) => e.a.startsWith('x:in:')) && calls.some((e) => e.b.startsWith('x:out:')));
    assert.ok(calls.some((e) => e.links[0].desc.includes(BAD)), 'the label of a line names both ends');
    for (const e of view.edges) { clean(page.edgePanel(e), 'a line’s panel'); clean(page.edgeTip(e), 'a line’s tooltip'); }
    for (const c of view.connectors) clean(page.connectorHTML(c), 'a card beside the board');
    for (const v of view.visible) { clean(page.cardHTML(v), 'a card'); clean(page.cardTip(v), 'a card’s tooltip'); }
    clean(page.context(), 'the heading');
    for (const x of [`f:${HOSTILE}`, `f:${HOSTILE_TEST}`, id(HOSTILE, rack), id(HOSTILE, other), id(HOSTILE_TEST, title), id('till/sell.ts', sale), 'n:shop.oven']) {
      clean(page.itemPanel(x), 'a panel');
      const sections = page.sections(x);
      assert.equal(sections.length, x.startsWith('n:') ? 0 : x.startsWith('f:') ? 1 : 2, x);
      for (const s of sections) clean(s.html, 'a section');
      if (!sections.length) continue;
      const box = { isConnected: true, innerHTML: '' };
      await sections[0].bind({ querySelector: () => box });
      clean(box.innerHTML, 'the code');
      assert.equal(box.innerHTML.match(/class="cv-l"/g).length, lines.length);
    }
    const [, uses] = page.sections(id(HOSTILE, other));
    for (const what of ['Called from <span class="c">2<', 'Called from tests <span class="c">1<', '3×']) assert.ok(uses.html.includes(what), what);
    clean(page.search('rack'), 'the search'); clean(page.search('<img'), 'the search');
  } finally { cleanup(root); }
});

test('line numbers and counts that are no numbers stay text, should a graph.json ever hold some', async () => {
  const g = structuredClone(G), file = g.files.find((f) => f.p === 'oven/bake.ts');
  for (const s of file.s) { s[2] = '1<img src=x>'; s[5] = '2<img src=x>'; }
  for (const row of g.calls) row[4] = '2<img src=x>';
  const page = openPage(shop, { G: g });
  for (const x of ['f:oven/bake.ts', 's:oven/bake.ts#0']) { clean(page.itemPanel(x), x); for (const s of page.sections(x)) clean(s.html, x); }
  for (const e of (await page.board('f:oven/bake.ts')).edges) { clean(page.edgePanel(e), 'a line'); clean(page.edgeTip(e), 'a line'); }
});
