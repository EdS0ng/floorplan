// fp2 1.0: can the vendored layout engine draw lane bands? The viewer's bands (step 1.2) rest on ELK's
// partitioning, which the fork plan had only read about, never run. This runs the real bundle (elkjs 0.9.3)
// in Node with the options the viewer passes today plus the band options, and measures where cards land.
// A band holds when its x span ends before the next band's span starts, with bands left to right in order.
//
// The answer is yes, but not with partitions alone. The set that works is the one floorplanBands() in
// assets/model-ext.js returns (step 1.2). bandOptions() below calls it, so every test here runs on the options
// the viewer really sends. The rules for which band a card goes to are tested in fork-bands.test.mjs.
//
// What holds, and is asserted: with bandOptions() every lane, the cards with no lane and the externals each
// get their own column, in that order, with 'in' connectors left of all of them and 'out' connectors right
// of all of them. That covers unlinked cards, externals, links against lane order, loops and empty lanes.
//
// What does not hold, also asserted so that nobody walks back into it:
// - Partitions alone are not enough. When a card's only links go to connectors of one side, ELK quietly
//   gives it the layer constraint FIRST or LAST, and then rejects the layout as soon as that card is not in
//   the first or last band. Setting the constraint to NONE on every card switches that off.
// - 'elk.separateConnectedComponents' must be 'false'. With the viewer's 'true', each island of cards is
//   laid out alone and packed beside the others, and the bands fall apart.
// - ELK's default way of breaking cycles (GREEDY) must be swapped for DEPTH_FIRST. Where cards in one lane
//   link each other in a loop, GREEDY may turn round a link that runs between two lanes. That contradicts
//   the partition order, and ELK then either fails inside its crossing step or returns bands that overlap.
//   DEPTH_FIRST only ever turns round a link that closes a loop, and no link between two bands does.
// - The viewer's LAST constraint on external cards must go. The last partition already puts externals on
//   the right, the picture is the same with or without LAST, and LAST makes ELK reject an external that
//   links to another external.
// - Not asserted: the plan's fallback, sorting cards by lane and leaning on ELK's model order with no
//   partitioning. It was tried, with separateConnectedComponents on and off, and gives no columns. At best
//   it keeps the bands on two of the six kinds of board named below (unlinked cards, empty lane), the same
//   two the viewer keeps today by chance, and on 9 of the sixty made-up boards, against 8 for the viewer today
//   (both counted in step 1.0 over all sixty, the five boards with a single band included).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SKILL } from './helpers.mjs';

// The bundle is a browser build wrapped for every loader. Under require() it takes its CommonJS branch and
// returns the class the page gets as the global ELK. With no workerUrl it lays out in this process, as in
// the page. Nothing is installed.
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));
const elk = new ELK();

/** The graph options layout() in viewer.html passes today, read from the source so this proof follows it. */
function viewerOptions() {
  const src = fs.readFileSync(path.join(SKILL, 'assets', 'viewer.html'), 'utf8');
  const fn = src.slice(src.indexOf('async function layout(view)'));
  const block = /layoutOptions: \{\s*('elk\.algorithm'[\s\S]*?)\}/.exec(fn)?.[1] || '';
  return Object.fromEntries([...block.matchAll(/'([^']+)': '([^']*)'/g)].map((m) => [m[1], m[2]]));
}
const VIEWER_OPTIONS = viewerOptions();

// model-ext.js is a plain script with no exports, like graph-query.js, so it is read and run the way
// serve.mjs runs the query code.
const { floorplanBands } = new Function(`${fs.readFileSync(path.join(SKILL, 'assets', 'model-ext.js'), 'utf8')}\nreturn { floorplanBands };`)();

/**
 * The ELK options a banded board adds, from the real builder. Lanes take partitions in order, then cards with
 * no lane, then externals. Returns { graph, card, ... }: options for the graph, and a Map of options for each
 * card. Connectors get none. Returns null for a board the builder leaves without bands.
 */
function bandOptions(cards, lanes) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  return floorplanBands({ model: { lanes } }, 'n:shop', cards.map((c) => c.id), (id) => byId.get(id));
}
const PARTITION = 'elk.partitioning.partition', CONSTRAINT = 'elk.layered.layering.layerConstraint', CYCLES = 'elk.layered.cycleBreaking.strategy';
/** The same options with each card's part rewritten, to show what a missing or different option does. */
const changeCards = (options, change) => ({ graph: options.graph, card: new Map([...options.card].map(([id, o]) => [id, change({ ...o }, id)])) });
/** The same options with one graph option left out, so ELK falls back to its own default for it. */
const withoutGraphOption = (options, key) => ({ graph: Object.fromEntries(Object.entries(options.graph).filter(([k]) => k !== key)), card: options.card });

/**
 * Lays a board out the way layout() in viewer.html does: card sizes, connector constraints and graph
 * options are the viewer's, and the band options go on top. Returns each card and connector's box by id.
 * A board is { lanes, cards: [{ id, level?, lane?, kind? }], connectors: [{ id, side }], links: [[from, to]] }.
 */
async function layoutBoard(board, options = bandOptions(board.cards, board.lanes)) {
  const degree = new Map();
  for (const link of board.links) for (const id of link) degree.set(id, (degree.get(id) || 0) + 1);
  const children = [];
  for (const c of board.cards) children.push({ id: c.id, width: 300, height: Math.max(128, (degree.get(c.id) || 0) * 7 + 28), layoutOptions: { ...options.card.get(c.id) } });
  for (const c of board.connectors || []) {
    children.push({ id: c.id, width: 200, height: Math.max(42, (degree.get(c.id) || 0) * 7 + 14),
      layoutOptions: { [CONSTRAINT]: c.side === 'in' ? 'FIRST_SEPARATE' : 'LAST_SEPARATE' } });
  }
  const res = await elk.layout({
    id: 'g', children,
    edges: board.links.map(([a, b], i) => ({ id: 'e' + i, sources: [a], targets: [b] })),
    layoutOptions: { ...VIEWER_OPTIONS, ...options.graph },
  });
  return new Map(res.children.map((c) => [c.id, c]));
}

/** The columns of a laid out board, left to right as they should be: 'in', each partition in order, 'out'. */
function columns(board, options, boxes) {
  const spans = new Map();
  const grow = (key, id) => {
    const box = boxes.get(id);
    assert.ok(box && Number.isFinite(box.x) && Number.isFinite(box.width), `${id} has a place on the board`);
    const s = spans.get(key) || { key, x0: Infinity, x1: -Infinity, ids: [] };
    s.x0 = Math.min(s.x0, box.x); s.x1 = Math.max(s.x1, box.x + box.width); s.ids.push(id);
    spans.set(key, s);
  };
  for (const c of board.cards) grow(Number(options.card.get(c.id)[PARTITION]), c.id);
  for (const c of board.connectors || []) grow(c.side, c.id);
  const bands = [...spans.values()].filter((s) => typeof s.key === 'number').sort((a, b) => a.key - b.key);
  return [spans.get('in'), ...bands, spans.get('out')].filter(Boolean);
}
const describeColumns = (cols) => cols.map((c) => `${c.key}[${c.x0}-${c.x1}]`).join(' ');
/** Every pair of neighbouring columns where the left one does not end before the right one starts. */
const overlaps = (cols) => cols.slice(1).flatMap((right, i) => (cols[i].x1 < right.x0 ? [] : [`${cols[i].key} reaches into ${right.key}`]));

/** Lays the board out and checks its bands. Returns the columns, so a test can also check which bands exist. */
async function assertBands(board, options = bandOptions(board.cards, board.lanes), label = '') {
  assert.ok(options, `${label}the board has bands`);
  const cols = columns(board, options, await layoutBoard(board, options));
  assert.deepEqual(overlaps(cols), [], `${label}each band ends before the next one starts: ${describeColumns(cols)}`);
  return cols;
}
const keys = (cols) => cols.map((c) => c.key);
const idsOf = (cols, key) => cols.find((c) => c.key === key).ids;

// ---- a sample shop: pages call services, services call the data layer ----
const LANES = [{ id: 'web', label: 'Web' }, { id: 'service', label: 'Service' }, { id: 'data', label: 'Data' }];
// Every card of ours is a module, as on a domain's board: that is the level that goes by lane.
const module = (id, lane) => ({ id, level: 'module', role: 'product', ...(lane ? { lane } : {}) });
const web = (id) => module(id, 'web'), service = (id) => module(id, 'service'), data = (id) => module(id, 'data');
const external = (id) => ({ id, kind: 'external' });
/** A card on a system's board, which goes by role. */
const domain = (id, role) => ({ id, level: 'domain', role });
const usedBy = (name) => ({ id: `x:in:${name}`, side: 'in' }), uses = (name) => ({ id: `x:out:${name}`, side: 'out' });
const SHOP = [web('cart-page'), service('cart-service'), data('order-table')];
const SHOP_LINKS = [['cart-page', 'cart-service'], ['cart-service', 'order-table']];

test('the vendored layout engine runs in Node and knows every option a banded board sets', async () => {
  const known = new Set((await elk.knownLayoutOptions()).map((o) => o.id));
  const graphOptions = Object.keys(bandOptions(SHOP, LANES).graph);
  assert.deepEqual(graphOptions, ['elk.partitioning.activate', 'elk.separateConnectedComponents', CYCLES]);
  for (const key of [...graphOptions, PARTITION, CONSTRAINT]) assert.ok(known.has(`org.eclipse.${key}`), key);
  // the band check reads x, so it needs the viewer to lay out left to right in layers
  assert.equal(VIEWER_OPTIONS['elk.algorithm'], 'layered');
  assert.equal(VIEWER_OPTIONS['elk.direction'], 'RIGHT');
  assert.ok(Object.keys(VIEWER_OPTIONS).length >= 10, 'the options layout() passes were read from viewer.html');
});

test('lane bands: several cards per lane, linked from callers to callees', async () => {
  const board = {
    lanes: LANES,
    cards: [web('cart-page'), web('product-page'), web('checkout-page'), service('cart-service'), service('pricing'), service('orders'), data('order-table'), data('product-table')],
    // one link stays inside a lane (cart-page to product-page), so a band can be more than one layer wide
    links: [['cart-page', 'cart-service'], ['cart-page', 'product-page'], ['product-page', 'pricing'], ['checkout-page', 'orders'], ['checkout-page', 'cart-service'],
      ['cart-service', 'pricing'], ['orders', 'pricing'], ['orders', 'order-table'], ['pricing', 'product-table']],
  };
  assert.equal(bandOptions(board.cards, board.lanes).key, 'lane');
  const cols = await assertBands(board);
  assert.deepEqual(keys(cols), [0, 1, 2]);
  assert.deepEqual(idsOf(cols, 0), ['cart-page', 'product-page', 'checkout-page']);
  assert.deepEqual(idsOf(cols, 2), ['order-table', 'product-table']);
});

test('lane bands: a card with no links still sits in its lane', async () => {
  // one unlinked card per lane, beside the linked ones
  const mixed = { lanes: LANES, cards: [...SHOP, web('help-page'), service('audit-log'), data('seed-rows')], links: SHOP_LINKS };
  assert.deepEqual(keys(await assertBands(mixed)), [0, 1, 2]);
  // the unlinked card is the only one in the middle lane
  const alone = { lanes: LANES, cards: [web('cart-page'), service('audit-log'), data('order-table')], links: [['cart-page', 'order-table']] };
  assert.deepEqual(keys(await assertBands(alone)), [0, 1, 2]);
  // nothing is linked at all, and the cards are listed callee first
  const loose = { lanes: LANES, cards: [data('seed-rows'), service('audit-log'), web('help-page')], links: [] };
  assert.deepEqual(keys(await assertBands(loose)), [0, 1, 2]);
});

test('lane bands: external cards take the last band, linked or not, whichever way their links run', async () => {
  const board = {
    lanes: LANES,
    cards: [...SHOP, external('card-processor'), external('mail-relay'), external('idle-vendor')],
    // card-processor is called and calls back; mail-relay is called from the first lane; idle-vendor has no links
    links: [...SHOP_LINKS, ['cart-service', 'card-processor'], ['card-processor', 'cart-service'], ['card-processor', 'cart-page'], ['cart-page', 'mail-relay']],
  };
  const cols = await assertBands(board);
  assert.deepEqual(keys(cols), [0, 1, 2, 4]);
  assert.deepEqual(idsOf(cols, 4), ['card-processor', 'mail-relay', 'idle-vendor']);
});

test('lane bands: a card with no lane sits after the lanes and before the externals', async () => {
  const board = { lanes: LANES, cards: [...SHOP, module('stray-script'), module('old-job', 'not-a-lane'), external('card-processor')],
    links: [...SHOP_LINKS, ['stray-script', 'cart-page'], ['card-processor', 'stray-script']] };
  const cols = await assertBands(board);
  assert.deepEqual(keys(cols), [0, 1, 2, 3, 4]);
  assert.deepEqual(idsOf(cols, 3), ['stray-script', 'old-job']);
});

// A board with both connector kinds. Four cards are linked to nothing but connectors, and for three of them
// ELK's quiet FIRST or LAST constraint cannot be met: stock-sync is used from outside only but sits in the
// last lane, and help-page and export-job use the outside only but have a band to their right.
const CONNECTED = {
  lanes: LANES,
  cards: [...SHOP, web('help-page'), web('landing-page'), data('stock-sync'), data('export-job'), external('card-processor')],
  connectors: [usedBy('admin'), usedBy('mobile'), uses('billing'), uses('search')],
  links: [...SHOP_LINKS, ['cart-service', 'card-processor'],
    ['x:in:admin', 'cart-service'], ['x:in:mobile', 'cart-page'], ['x:in:admin', 'landing-page'], ['x:in:mobile', 'stock-sync'], ['x:in:admin', 'card-processor'],
    ['cart-page', 'x:out:billing'], ['order-table', 'x:out:search'], ['help-page', 'x:out:search'], ['export-job', 'x:out:billing'], ['card-processor', 'x:out:billing']],
};

test('lane bands: connectors stay outside every band, used-by on the far left and uses on the far right', async () => {
  const cols = await assertBands(CONNECTED);
  assert.deepEqual(keys(cols), ['in', 0, 1, 2, 4, 'out']);
  assert.deepEqual(idsOf(cols, 'in'), ['x:in:admin', 'x:in:mobile']);
  assert.deepEqual(idsOf(cols, 'out'), ['x:out:billing', 'x:out:search']);
  // each connector kind is one column: the boxes share a left edge
  for (const side of ['in', 'out']) { const c = cols.find((x) => x.key === side); assert.equal(c.x1 - c.x0, 200, `${side} connectors share one column`); }
});

test('lane bands: a link against lane order does not pull a card out of its lane', async () => {
  const board = {
    lanes: LANES,
    cards: [web('cart-page'), web('product-page'), service('cart-service'), data('order-table'), data('product-table')],
    links: [['cart-page', 'cart-service'], ['cart-service', 'order-table'], ['order-table', 'cart-page'], ['product-table', 'product-page'], ['cart-service', 'product-page']],
  };
  assert.deepEqual(keys(await assertBands(board)), [0, 1, 2]);
  // and when every link runs the wrong way
  const backwards = { lanes: LANES, cards: SHOP, links: [['order-table', 'cart-service'], ['cart-service', 'cart-page'], ['order-table', 'cart-page']] };
  assert.deepEqual(keys(await assertBands(backwards)), [0, 1, 2]);
});

test('lane bands: a lane with no cards on the board leaves no gap in the order', async () => {
  const middle = { lanes: LANES, cards: [web('cart-page'), web('product-page'), data('order-table'), data('product-table')], links: [['cart-page', 'order-table'], ['product-page', 'product-table']] };
  assert.deepEqual(keys(await assertBands(middle)), [0, 2]);
  const first = { lanes: LANES, cards: [service('cart-service'), data('order-table'), external('card-processor')], links: [['cart-service', 'order-table'], ['cart-service', 'card-processor']] };
  assert.deepEqual(keys(await assertBands(first)), [1, 2, 4]);
});

test('role bands: root, product, shared, cards with no role, externals, then tooling, whichever way the links run', async () => {
  const board = {
    lanes: LANES,
    // listed back to front
    cards: [domain('seed-scripts', 'tooling'), external('card-processor'), { id: 'loose-file' }, domain('kit', 'shared'), domain('orders', 'product'), domain('catalog', 'product'), domain('start-up', 'root')],
    connectors: [usedBy('admin'), uses('billing')],
    links: [['start-up', 'orders'], ['start-up', 'catalog'], ['orders', 'catalog'], ['orders', 'kit'], ['catalog', 'kit'], ['orders', 'card-processor'],
      // against the order: tooling calls into the product and out, an external calls back, shared code reaches up
      ['seed-scripts', 'catalog'], ['seed-scripts', 'card-processor'], ['card-processor', 'orders'], ['kit', 'start-up'], ['loose-file', 'kit'],
      ['x:in:admin', 'orders'], ['x:in:admin', 'seed-scripts'], ['kit', 'x:out:billing'], ['start-up', 'x:out:billing']],
  };
  const options = bandOptions(board.cards, board.lanes);
  assert.equal(options.key, 'role');
  const cols = await assertBands(board, options);
  assert.deepEqual(keys(cols), ['in', 0, 1, 2, 3, 4, 5, 'out']);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((k) => idsOf(cols, k)), [['start-up'], ['orders', 'catalog'], ['kit'], ['loose-file'], ['card-processor'], ['seed-scripts']]);
  // the root board: systems, with no connectors and nothing linked
  const top = { lanes: LANES, cards: [{ id: 'tools', level: 'system', role: 'tooling' }, external('card-processor'), { id: 'shop', level: 'system', role: 'product' }], links: [] };
  assert.deepEqual(keys(await assertBands(top)), [1, 4, 5]);
});

test('partitions alone are not enough: without the NONE constraint ELK rejects a card linked only to connectors', async () => {
  const asPlanned = changeCards(bandOptions(CONNECTED.cards, CONNECTED.lanes), (o) => { delete o[CONSTRAINT]; return o; });
  await assert.rejects(layoutBoard(CONNECTED, asPlanned), /layer constraint set to (FIRST|LAST), but has at least one/);
  // the smallest board that shows it, for each side
  const usedOnly = { lanes: LANES, cards: [...SHOP, service('stock-sync')], connectors: [usedBy('admin')], links: [...SHOP_LINKS, ['x:in:admin', 'stock-sync']] };
  const usesOnly = { lanes: LANES, cards: [...SHOP, service('export-job')], connectors: [uses('billing')], links: [...SHOP_LINKS, ['export-job', 'x:out:billing']] };
  for (const [board, constraint] of [[usedOnly, 'FIRST'], [usesOnly, 'LAST']]) {
    const bare = changeCards(bandOptions(board.cards, board.lanes), (o) => { delete o[CONSTRAINT]; return o; });
    await assert.rejects(layoutBoard(board, bare), new RegExp(`layer constraint set to ${constraint}, but has at least one`));
    await assertBands(board);
  }
});

test('separateConnectedComponents must be false: with the viewer\'s true, unlinked cards leave their bands', async () => {
  const loose = { lanes: LANES, cards: [data('seed-rows'), service('audit-log'), web('help-page')], links: [] };
  const options = bandOptions(loose.cards, loose.lanes);
  const separated = { graph: { ...options.graph, 'elk.separateConnectedComponents': 'true' }, card: options.card };
  assert.notDeepEqual(overlaps(columns(loose, separated, await layoutBoard(loose, separated))), [], 'bands overlap when islands are laid out one by one');
  assert.equal(VIEWER_OPTIONS['elk.separateConnectedComponents'], 'true', 'the viewer turns it on today, so a banded board has to turn it off');
});

test('the default cycle breaker must go: with loops inside lanes it breaks the bands or fails, DEPTH_FIRST does not', async () => {
  const greedy = (board) => withoutGraphOption(bandOptions(board.cards, board.lanes), CYCLES);
  // two pages that link each other, two tables that link each other, and one link against lane order
  const overlapping = {
    lanes: LANES,
    cards: [web('cart-page'), web('checkout-page'), service('orders'), data('order-table'), data('order-lines')],
    links: [['cart-page', 'checkout-page'], ['checkout-page', 'cart-page'], ['checkout-page', 'orders'], ['order-table', 'orders'], ['order-table', 'order-lines'], ['order-lines', 'order-table']],
  };
  const cols = columns(overlapping, greedy(overlapping), await layoutBoard(overlapping, greedy(overlapping)));
  assert.deepEqual(overlaps(cols), ['0 reaches into 1'], `the web band runs into the service band: ${describeColumns(cols)}`);
  assert.deepEqual(keys(await assertBands(overlapping)), [0, 1, 2]);
  // much the same board, and ELK fails outright
  const failing = {
    lanes: LANES,
    cards: [web('cart-page'), web('product-page'), web('help-page'), service('pricing'), data('price-table'), data('price-rules')],
    links: [['product-page', 'help-page'], ['price-rules', 'pricing'], ['price-table', 'price-rules'], ['price-rules', 'price-table'], ['cart-page', 'pricing'], ['cart-page', 'product-page'], ['product-page', 'cart-page']],
  };
  await assert.rejects(layoutBoard(failing, greedy(failing)));
  assert.deepEqual(keys(await assertBands(failing)), [0, 1, 2]);
  // it does not take a link against lane order: here every link runs from a caller to a callee or stays in its lane
  const forward = {
    lanes: LANES,
    cards: [web('cart-page'), web('help-page'), web('checkout-page'), service('audit-log'), service('orders'), service('pricing'), data('order-table'), data('order-lines'), data('price-table'), data('price-rules')],
    links: [['cart-page', 'checkout-page'], ['cart-page', 'orders'], ['checkout-page', 'cart-page'], ['orders', 'pricing'], ['orders', 'price-rules'], ['pricing', 'order-table'],
      ['order-table', 'order-lines'], ['order-lines', 'price-rules'], ['price-table', 'order-table'], ['price-rules', 'price-table']],
  };
  await assert.rejects(layoutBoard(forward, greedy(forward)));
  assert.deepEqual(keys(await assertBands(forward)), [0, 1, 2]);
});

test('the LAST constraint on external cards must go: it changes nothing, and it fails when externals are linked', async () => {
  const withLast = (board) => changeCards(bandOptions(board.cards, board.lanes), (o, id) => (board.cards.find((c) => c.id === id).kind === 'external' ? { ...o, [CONSTRAINT]: 'LAST' } : o));
  // same picture with and without it
  const place = (boxes) => [...boxes].map(([id, b]) => [id, b.x, b.y]);
  assert.deepEqual(place(await layoutBoard(CONNECTED, withLast(CONNECTED))), place(await layoutBoard(CONNECTED)));
  // one external linked to another: fine with NONE, rejected with LAST
  const chained = { lanes: LANES, cards: [...SHOP, external('card-processor'), external('fraud-check')], links: [...SHOP_LINKS, ['cart-service', 'card-processor'], ['card-processor', 'fraud-check']] };
  assert.deepEqual(keys(await assertBands(chained)), [0, 1, 2, 4]);
  await assert.rejects(layoutBoard(chained, withLast(chained)), /layer constraint set to LAST, but has at least one outgoing edge/);
});

/** A small repeatable random source, so the boards below are the same on every run. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/**
 * A made-up board. Odd seeds give a loose one: up to nine cards dropped into up to four lanes, or into none,
 * and linked any way round. Even seeds give a busy one: three or four lanes with three to five cards each,
 * every card linking twice into its own lane or the next, which is where loops inside a lane come from.
 * Both get externals and connectors.
 */
function randomBoard(seed) {
  const next = seeded(seed), int = (n) => Math.floor(next() * n), pick = (list) => list[int(list.length)];
  const busy = seed % 2 === 0;
  const lanes = Array.from({ length: busy ? 3 + int(2) : 1 + int(4) }, (_, i) => ({ id: `lane-${i}` }));
  const laneAt = new Map(lanes.map((lane, i) => [lane.id, i]));
  const inner = busy
    ? lanes.flatMap((lane, at) => Array.from({ length: 3 + int(3) }, (_, i) => module(`card-${at}-${i}`, lane.id)))
    : Array.from({ length: 1 + int(9) }, (_, i) => (next() < 0.12 ? module(`card-${i}`) : module(`card-${i}`, pick(lanes).id)));
  // the viewer does not list cards lane by lane, so a busy board is shuffled
  if (busy) for (let i = inner.length - 1; i > 0; i--) { const j = int(i + 1); [inner[i], inner[j]] = [inner[j], inner[i]]; }
  const outer = Array.from({ length: int(3) }, (_, i) => external(`vendor-${i}`));
  const cards = [...inner, ...outer];
  const links = [];
  const link = (a, b) => { if (a !== b) links.push([a, b]); };
  if (busy) for (const c of inner) for (let i = 0; i < 2; i++) link(c.id, pick(inner.filter((d) => [0, 1].includes(laneAt.get(d.lane) - laneAt.get(c.lane)))).id);
  else for (let i = int(inner.length * 2); i > 0; i--) link(pick(inner).id, pick(inner).id);
  for (const e of outer) for (let i = int(3); i > 0; i--) (next() < 0.8 ? link(pick(inner).id, e.id) : link(e.id, pick(inner).id));
  if (outer.length > 1 && next() < 0.4) link(outer[0].id, outer[1].id);
  const connectors = [];
  for (let i = int(3); i > 0; i--) { const c = usedBy(`caller-${i}`); connectors.push(c); for (let k = 1 + int(2); k > 0; k--) link(c.id, pick(cards).id); }
  for (let i = int(3); i > 0; i--) { const c = uses(`callee-${i}`); connectors.push(c); for (let k = 1 + int(2); k > 0; k--) link(pick(cards).id, c.id); }
  return { lanes, cards, connectors, links };
}

// The net under the named boards. It is not an easy set. On five of the sixty every card lands in one band,
// and the builder leaves such a board as the viewer lays it out today. Measured once on the other fifty-five:
// without DEPTH_FIRST 7 fail (5 inside ELK, 2 with overlapping bands), without the NONE constraint ELK rejects
// 8, with LAST on externals it rejects 3, and with separateConnectedComponents on 23 lose their bands. The
// viewer as it is today, with no band options, keeps band order on 4 of them by chance. All fifty-five hold
// with the builder's options.
test('lane bands hold on sixty made-up boards', async () => {
  /** How many bands a board's cards fall into, counted here and not by the builder. */
  const bandCount = (board) => new Set(board.cards.map((c) => (c.kind === 'external' ? 'external' : board.lanes.some((l) => l.id === c.lane) ? c.lane : 'none'))).size;
  let banded = 0, withConnectors = 0, withExternals = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const board = randomBoard(seed);
    const options = bandOptions(board.cards, board.lanes);
    assert.equal(!!options, bandCount(board) > 1, `board ${seed}: it has bands exactly when its cards fall into more than one`);
    if (!options) continue;
    const cols = await assertBands(board, options, `board ${seed}: `);
    assert.equal(keys(cols).filter((k) => typeof k === 'number').length, bandCount(board), `board ${seed}: one column per band`);
    banded++;
    if (board.connectors.length) withConnectors++;
    if (board.cards.some((c) => c.kind === 'external')) withExternals++;
  }
  assert.equal(banded, 55, 'the boards with more than one band');
  assert.ok(withConnectors >= 20 && withExternals >= 20, 'the boards cover connectors and externals');
});
