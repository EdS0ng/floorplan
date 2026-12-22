// fp2 (fork): the guidance an agent reads while it draws a map (SKILL.md, references/, workflow.json) says what
// the scripts really do. The full example in schema.md is built on a made-up shop with the files it names, and
// the lines the documents quote are looked for in what the build prints.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL, makeProject, run, scanAndBuild, readJson, readGraph, cleanup } from './helpers.mjs';

const read = (name) => fs.readFileSync(path.join(SKILL, name), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_DOC = read('references/schema.md');
const EXAMPLE = JSON.parse(/## Full example[\s\S]*?```json\n([\s\S]*?)```/.exec(SCHEMA_DOC)[1]);

// ---------- SKILL.md ----------
test('SKILL.md: the description is under 1024 characters, the most the Pi coding agent takes', () => {
  const front = /^---\n([\s\S]*?)\n---/.exec(read('SKILL.md'))[1];
  const description = JSON.parse(/^description: (".*")$/m.exec(front)[1]);
  assert.ok(description.length > 0 && description.length < 1024, `it is ${description.length} characters`);
});

// ---------- schema.md ----------
/** Every property name in a JSON schema, with the path to it. */
function keysOf(schema, at = '') {
  return [
    ...Object.entries(schema.properties || {}).flatMap(([k, v]) => [{ key: k, at: `${at}${k}` }, ...keysOf(v, `${at}${k}.`)]),
    ...(schema.items ? keysOf(schema.items, at) : []),
  ];
}

test('schema.md names every key the architecture schema in workflow.json has', () => {
  const keys = keysOf(readJson(path.join(SKILL, 'workflow.json')).schemas.architecture);
  for (const k of ['git', 'lanes', 'lanes.kind', 'tests.patterns', 'nodes.lane', 'nodes.role', 'nodes.level']) assert.ok(keys.some((x) => x.at === k), `the schema has ${k}`);
  // as code (`lane`) or as a key in an example ("lane":)
  const missing = keys.filter(({ key }) => !SCHEMA_DOC.includes(`\`${key}\``) && !SCHEMA_DOC.includes(`"${key}":`)).map((x) => x.at);
  assert.deepEqual(missing, []);
  // the choices of the model's own keys are spelled out too
  const node = readJson(path.join(SKILL, 'workflow.json')).schemas.architecture.properties.nodes.items.properties;
  for (const word of [...node.role.enum, ...node.level.enum, ...node.kind.enum]) assert.ok(SCHEMA_DOC.includes(`\`${word}\``), word);
});

const SHOP = {
  'package.json': JSON.stringify({ name: 'acme-shop', private: true, dependencies: { express: '^4.19.0', next: '^14.0.0', pg: '^8.0.0', react: '^18.0.0', stripe: '^15.0.0' } }),
  'shop-web/src/app/layout.tsx': `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
  'shop-web/src/app/page.tsx': `import { Button } from '../components/Button';\nexport default function Home() { return <Button>Browse</Button>; }\n`,
  'shop-web/src/app/products/page.tsx': `import { listProducts } from '../../lib/api';\nexport default async function Products() { return <ul>{(await listProducts()).length}</ul>; }\n`,
  'shop-web/src/app/checkout/page.tsx': `import { Button } from '../../components/Button';\nimport { placeOrder } from '../../lib/api';\nimport { asPrice } from '../../../../shop-shared/src/prices';\nexport default function Checkout() { return <Button onClick={() => placeOrder([])}>{asPrice(0)}</Button>; }\n`,
  'shop-web/src/app/checkout/page.test.tsx': `import Checkout from './page';\nif (!Checkout) throw new Error('no page');\n`,
  'shop-web/src/app/orders/page.tsx': `import { listOrders } from '../../lib/api';\nexport default async function Orders() { return <ul>{(await listOrders()).length}</ul>; }\n`,
  'shop-web/src/components/Button.tsx': `export const Button = (props) => <button {...props} />;\n`,
  'shop-web/src/lib/api.ts': `export const listProducts = () => fetch('/api/products').then((r) => r.json());\nexport const listOrders = () => fetch('/api/orders').then((r) => r.json());\nexport const placeOrder = (items) => fetch('/api/orders', { method: 'POST', body: JSON.stringify(items) });\n`,
  'shop-api/src/server.ts': `import express from 'express';\nimport catalog from './catalog/routes';\nimport orders from './orders/routes';\nimport { startReports } from './reports/daily';\nconst app = express();\napp.use('/api', catalog);\napp.use('/api', orders);\nstartReports();\napp.listen(3000);\n`,
  'shop-api/src/catalog/routes.ts': `import { Router } from 'express';\nimport { query } from '../db/client';\nconst router = Router();\nrouter.get('/products', async (req, res) => { res.json(await query('select * from products')); });\nexport default router;\n`,
  'shop-api/src/orders/routes.ts': `import { Router } from 'express';\nimport { query } from '../db/client';\nimport { charge } from './payments';\nconst router = Router();\nrouter.get('/orders', async (req, res) => { res.json(await query('select * from orders')); });\nrouter.post('/orders', async (req, res) => { res.json(await charge(req.body)); });\nexport default router;\n`,
  'shop-api/src/orders/payments.ts': `import Stripe from 'stripe';\nimport { total } from '../../../shop-shared/src/prices';\nconst stripe = new Stripe(process.env.STRIPE_KEY);\nexport const charge = (items) => stripe.paymentIntents.create({ amount: total(items), currency: 'eur' });\nexport const isUp = () => fetch('https://api.stripe.com/healthcheck').then((r) => r.ok);\n`,
  'shop-api/src/reports/daily.ts': `import { query } from '../db/client';\nexport const startReports = () => setInterval(() => query('select sum(total) from orders'), 86400000);\n`,
  'shop-api/src/db/client.ts': `import pg from 'pg';\nconst pool = new pg.Pool();\nexport const query = async (sql) => (await pool.query(sql)).rows;\n`,
  'shop-api/src/generated/types.ts': `export type Row = unknown;\n`,
  'shop-api/tests/orders.test.ts': `import { charge } from '../src/orders/payments';\nif (!charge) throw new Error('no charge');\n`,
  'shop-api/tests/basket.sample-data.ts': `import { total } from '../../shop-shared/src/prices';\nexport const basket = [{ price: 5 }];\nexport const due = total(basket);\n`,
  'shop-shared/src/prices.ts': `export const total = (items) => items.reduce((sum, i) => sum + i.price, 0);\nexport const asPrice = (cents) => (cents / 100).toFixed(2);\n`,
  'scripts/seed.ts': `console.log('adding products to try');\n`,
};
let shop, output, graph;
before(() => { shop = makeProject(SHOP, { repos: ['.'], arch: EXAMPLE }); output = scanAndBuild(shop); graph = readGraph(shop); });
after(() => cleanup(shop));
const lineOf = (start) => output.split('\n').find((l) => l.startsWith(start));

test('the full example in schema.md builds as a map with lanes: no errors, no warnings, every file in a part', () => {
  const result = JSON.parse(run('build.mjs', shop, '--no-claude-md', '--json'));
  assert.deepEqual([result.ok, result.errors, result.warnings], [true, [], []]);
  assert.equal(result.files.unassigned, 0);
  assert.deepEqual(graph.meta.model.lanes, EXAMPLE.lanes);
  assert.equal(result.notes.gitMode, 'authored');
  const model = Object.fromEntries(graph.nodes.map((n) => [n.id, [n.level, n.role, n.lane, n.kind]]));
  assert.deepEqual(model['shop.start.server'], ['module', 'root', 'api', 'service']);
  assert.deepEqual(model['shop.reports'], ['domain', 'product', 'api', 'service'], 'a domain too small to split owns its files and takes a lane');
  assert.deepEqual(model['shop.basics.data'], ['module', 'shared', 'api', 'data']);
  assert.deepEqual(model.tools, ['system', 'tooling', undefined, 'script']);
  assert.deepEqual(model.stripe, [undefined, undefined, undefined, 'external']);
});

test('the TESTS lines schema.md quotes are the ones its example prints', () => {
  const quoted = /```\n(TESTS [\s\S]*?)```/.exec(SCHEMA_DOC)[1].trimEnd().split('\n');
  const printed = output.split('\n');
  assert.equal(quoted.length, 2);
  for (const l of quoted) assert.ok(printed.includes(l), `${l}\n--- printed ---\n${printed.filter((x) => /TESTS|→/.test(x)).join('\n')}`);
  assert.deepEqual(graph.files.filter((f) => f.t).map((f) => [f.p, f.n, f.placed]).sort(), [
    ['shop-api/tests/basket.sample-data.ts', 'shop.basics.prices', 'imports'],
    ['shop-api/tests/orders.test.ts', 'shop.orders.server', 'imports'],
    ['shop-web/src/app/checkout/page.test.tsx', 'shop.orders.pages', 'glob'],
  ]);
});

test('the change plan schema.md shows works on its full example, and the PLANS line it quotes is the one printed', () => {
  const plan = JSON.parse(/## Change plans[\s\S]*?```json\n([\s\S]*?)```/.exec(SCHEMA_DOC)[1]);
  const file = path.join(shop, 'floorplan', 'plans', `${plan.id}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(plan));
  try {
    const result = JSON.parse(run('build.mjs', shop, '--no-claude-md', '--json'));
    assert.deepEqual([result.ok, result.warnings], [true, []]);
    const line = result.report.split('\n').find((l) => l.startsWith(`  ${plan.id} (`)).trim();
    assert.ok(SCHEMA_DOC.includes(`\`${line}\``), line);
  } finally { fs.rmSync(path.dirname(file), { recursive: true }); run('build.mjs', shop, '--no-claude-md'); }
});

// ---------- the lines the documents quote ----------
const SKILL_DOC = read('SKILL.md'), GUIDE = read('references/choosing-boundaries.md');
/** Builds the example after `change` and returns what the build said, whether or not it worked. */
function buildWith(change) {
  const arch = structuredClone(EXAMPLE);
  change(arch);
  const p = makeProject(SHOP, { repos: ['.'], arch });
  try {
    run('scan.mjs', p);
    try { return JSON.parse(run('build.mjs', p, '--no-claude-md', '--json')); } catch (e) { return JSON.parse(e.stdout); }
  } finally { cleanup(p); }
}
const node = (arch, id) => arch.nodes.find((n) => n.id === id);
/** The document has the text, and one of the lines does too. */
const quotes = (doc, text, lines) => {
  assert.ok(doc.includes(text), `not in the document: ${text}`);
  assert.ok(lines.some((l) => l.includes(text)), `${text}\n--- the scripts said ---\n${lines.join('\n')}`);
};

test('the errors and warnings schema.md and choosing-boundaries.md quote are the build\'s own words', () => {
  quotes(SCHEMA_DOC, 'git "all" must be "authored" (keep the files people write in git), or left out to keep the whole map folder out of git', buildWith((a) => { a.git = 'all'; }).errors);
  quotes(SCHEMA_DOC, 'lanes must be a non-empty array of { id, label, kind }', buildWith((a) => { a.lanes = []; }).errors);
  quotes(SCHEMA_DOC, 'nodes[7] ("shop.orders") has lane and role, but architecture.json declares no "lanes".', buildWith((a) => { delete a.lanes; Object.assign(node(a, 'shop.orders'), { lane: 'api', role: 'shared' }); }).errors);
  quotes(SCHEMA_DOC, 'nodes[10] ("shop.reports") owns files and has no smaller parts, so it needs a lane: one of web, api, shared. (A node with the role "tooling" needs none.)', buildWith((a) => { delete node(a, 'shop.reports').lane; }).errors);
  const left = buildWith((a) => { a.nodes.push({ id: 'tests', label: 'Tests', kind: 'test', role: 'tooling', summary: 'Checks.', paths: ['shop-api/tests/**'] }); });
  assert.ok(left.ok && left.warnings.some((w) => w.startsWith('node "tests" holds only test files')), left.warnings.join('\n'));
  assert.ok(GUIDE.includes('`node "…" holds only test files`'));
});

test('the GIT and status lines SKILL.md quotes are the ones the scripts print', () => {
  quotes(SKILL_DOC, 'GIT  floorplan/ leaves its authored files for git to track', [lineOf('GIT  ')]);
  quotes(SKILL_DOC, 'GIT  floorplan/ is kept out of git (it ignores itself)', buildWith((a) => { delete a.git; }).report.split('\n'));
  const clone = makeProject(SHOP, { repos: ['.'], arch: EXAMPLE });
  try { quotes(SKILL_DOC, 'map kept in git, not built in this copy yet', run('status.mjs', clone).split('\n')); } finally { cleanup(clone); }
});

test('workflow.json: every job that submits a whole architecture.json is told to keep the model\'s keys', () => {
  const jobs = Object.entries(readJson(path.join(SKILL, 'workflow.json')).jobs).filter(([, j]) => j.schema === 'architecture');
  assert.deepEqual(jobs.map(([name]) => name).sort(), ['architecture', 'plain_language', 'update_architecture']);
  for (const [name, job] of jobs) {
    const keep = job.instructions.find((t) => /\bkeep\b/i.test(t) && ['git', 'lanes', 'tests', 'lane', 'role', 'level'].every((k) => new RegExp(`\\b${k}\\b`).test(t)));
    assert.ok(keep, `jobs.${name}`);
  }
});
