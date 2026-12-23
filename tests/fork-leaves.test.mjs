// fp2 (fork): function leaves in the scan (plan 1b, step 4.1). On a map whose architecture.json declares "lanes",
// the scan also reads every declaration of each TypeScript, TSX and Python file, with its lines, whether other
// files can reach it, and a hash of its signature. A map without lanes scans exactly as before.
// Everything here is a made-up corner shop.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, SKILL, lib, makeProject, run, readJson, writeJson, cleanup } from './helpers.mjs';

const { LEAVES_VERSION, LEAF_KINDS, MAX_ANGLES, MAX_NESTING, SKIPPED, addLeaves, grammarOf, leafLines, loadGrammars, readLeaves } = await lib('leaves.mjs');
const { extract } = await lib('extract.mjs');
await loadGrammars(['typescript', 'tsx', 'python']);

const ts = (src) => readLeaves(src, 'typescript');
const py = (src) => readLeaves(src, 'python');
/** "kind name line-end" of each leaf, with "+" when others can reach it, and the names they use if those differ. */
const brief = ({ leaves }) => leaves.map((l) => `${l.kind} ${l.name} ${l.line}-${l.end}${l.exported ? ' +' : ''}${l.as ? ` as ${l.as.join(',')}` : ''}`);
const find = (r, name) => { const l = r.leaves.find((x) => x.name === name); assert.ok(l, `no leaf ${name}`); return l; };
const sigOf = (src, name, read = ts) => find(read(src), name).sig;

// ---------- the shop ----------
const TILL = `#!/usr/bin/env node
// The till. Every line of code here is in a leaf or an import.
import { price } from './price';
import {
  round,
} from './round';
export * from './receipt';

/** What is in the basket. */
export interface Basket {
  /** Bar codes. */
  items: string[];
}
type Id = string | number;
export enum Size { Small, Large }

const LIMIT = 10, STEP = 2;
export const {
  open,
  close: shut,
} = price;

export async function checkout(basket: Basket): Promise<number> {
  return basket.items.length * round(LIMIT);
}
const total = (basket: Basket) => {
  const inner = () => STEP;
  return inner();
};

export class Till {
  readonly id: Id = 1;
  #drawer = 0;
  constructor(private size: Size) {}
  get drawer() { return this.#drawer; }

  static of(size: Size) {
    return new Till(size);
  }
  private count() { return 1; }
  #empty() {}
  onSale = (id: Id) => {
    total({ items: [String(id)] });
  };
}
`;
const SHELF = `import { memo, forwardRef } from 'react';

interface Props { label: string }

export const Label = memo(({ label }: Props) => <b>{label}</b>);
const Field = forwardRef<HTMLInputElement, Props>(function Field(props, ref) {
  // a comment
  return <input ref={ref} {...props} />;
});
const labels = ['tea', 'milk'].map((l) => l.trim());

export default function Shelf() {
  return <>{labels.map((l) => <Label key={l} label={l} />)}<Field label="q" /></>;
}
`;
const STOCK = `from dataclasses import dataclass
import os, sys
from typing import (
    Any,
)

LIMIT: int = 10
_seen = set()
double = lambda n: n * 2
type Code = str


@dataclass
class Item:
    code: str

    @property
    def label(self) -> str:
        return self.code

    def __len__(self):
        return 1

    def _hide(self):
        pass


async def restock(item: Item) -> Any:
    return os.path, sys


def _count():
    # a comment
    return LIMIT
`;

// ---------- kinds, names and lines ----------
test('TypeScript: every kind of declaration, with its lines and whether others can reach it', () => {
  const r = ts(TILL);
  assert.equal(r.partial, false);
  assert.deepEqual(brief(r), [
    'type Basket 10-13 +', 'type Id 14-14', 'type Size 15-15 +',
    'const LIMIT 17-17', 'const STEP 17-17',
    'const open 18-21 +', 'const shut 18-21 +',
    'function checkout 23-25 +', 'function total 26-29',
    'class Till 31-45 +',
    'method Till.constructor 34-34 +', 'method Till.drawer 35-35 +', 'method Till.of 37-39 +',
    'method Till.count 40-40', 'method Till.#empty 41-41', 'method Till.onSale 42-44 +',
  ]);
  assert.equal(r.outside, 0, 'leaves and imports cover every line of code');
});

test('TSX: a component is a function, also inside memo and forwardRef, and a mapped list is a value', () => {
  const r = readLeaves(SHELF, 'tsx');
  assert.equal(r.partial, false);
  assert.deepEqual(brief(r), ['type Props 3-3', 'function Label 5-5 +', 'function Field 6-9', 'const labels 10-10', 'function Shelf 12-14 + as default']);
  assert.equal(r.outside, 0);
});

test('Python: every kind of declaration, and a leading underscore means private', () => {
  const r = py(STOCK);
  assert.equal(r.partial, false);
  assert.deepEqual(brief(r), [
    'const LIMIT 7-7 +', 'const _seen 8-8', 'function double 9-9 +', 'type Code 10-10 +',
    'class Item 13-25 +', 'method Item.label 17-19 +', 'method Item.__len__ 21-22 +', 'method Item._hide 24-25',
    'function restock 28-29 +', 'function _count 32-34',
  ]);
  assert.equal(r.outside, 0);
});

test('Python: tests, nested classes, and what an if or a try declares', () => {
  const r = py([
    'class TestTill(Base):', '    def test_open(self): pass', '    def helper(self): pass',
    'class Drawer(unittest.TestCase):', '    def test_shut(self): pass',
    'class Till:', '    class Meta:', '        def name(self): pass', '    def test_run(self): pass',
    'def test_sale(): pass',
    'try:', '    import fast', 'except ImportError:', '    fast = None',
    'a = b, (c, *d) = load()',
  ].join('\n'));
  assert.deepEqual(brief(r), [
    'class TestTill 1-3 +', 'test TestTill.test_open 2-2 +', 'method TestTill.helper 3-3 +',
    'class Drawer 4-5 +', 'test Drawer.test_shut 5-5 +',
    'class Till 6-9 +', 'class Till.Meta 7-8 +', 'method Till.Meta.name 8-8 +', 'method Till.test_run 9-9 +',
    'test test_sale 10-10 +', 'const fast 14-14 +', 'const a 15-15 +', 'const b 15-15 +', 'const c 15-15 +', 'const d 15-15 +',
  ]);
  assert.equal(r.outside, 2, 'try: and except:');
});

test('test blocks are named by their describe titles, in every form of the call', () => {
  const r = ts([
    "describe('till', () => {",
    '  beforeEach(() => {});',
    "  it('opens', async () => {", '    await open();', '  });',
    "  describe.each([1, 2])('drawer %i', () => {",
    "    test.each`a | b`('it\\'s shut', () => {});",
    "    it.todo('counts');",
    '  });',
    '  for (const s of sizes) {', '    test(`fits ${s}`, () => {});', '  }',
    "  test.skip(slow, 'too slow here');",
    '});',
    "['tea'].forEach((t) => { test.only('sells ' + t, () => {}); });",
    "await test('closes', { timeout: 5 }, closes);",
    "pattern.test('not a test', () => {});",
    "suite('empty', () => {});",
  ].join('\n'));
  assert.deepEqual(brief(r), [
    'test till > opens 3-5', "test till > drawer %i > it's shut 7-7", 'test till > drawer %i > counts 8-8',
    'test till > fits ${s} 11-11', "test 'sells ' + t 15-15", 'test closes 16-16',
  ]);
  const long = ts(`test('${'x'.repeat(5000)}', () => {});`).leaves[0].name;
  assert.equal(long.length, 300, 'a title is cut');
});

test('what a const is: a function, a class or a value', () => {
  const kinds = (src) => ts(src).leaves.map((l) => l.kind).join(' ');
  for (const v of ['() => 1', 'async function () {}', 'function* () {}', 'memo(() => 1)', 'React.memo(forwardRef(() => 1))', 'create<S>()((set) => 1)', '((a) => a) as Fn', '(() => 1) satisfies Fn'])
    assert.equal(kinds(`const x = ${v};`), 'function', v);
  for (const v of ['1', 'rows.map((r) => r.id)', '(() => 1)()', 'load().then(() => 1)', 'new Till(() => 1)', 'memo(Label)', 'Array.from(a, (x) => x)', '{ run: () => 1 }', 'await wait(() => 1)'])
    assert.equal(kinds(`const x = ${v};`), 'const', v);
  assert.deepEqual(brief(ts('export const Till = class { open() {} };')), ['class Till 1-1 +', 'method Till.open 1-1 +']);
});

test('decorators, overloads, namespaces, `declare` and default exports', () => {
  assert.deepEqual(brief(ts('@Shop()\nexport class Till {\n  @Log()\n  @Slow()\n  open() {}\n}')), ['class Till 1-6 +', 'method Till.open 3-5 +']);
  assert.deepEqual(brief(ts('export function sell(a: string): void;\nexport function sell(a: any) {}')), ['function sell 1-1 +', 'function sell 2-2 +']);
  assert.deepEqual(brief(ts('namespace Shop.Till {\n  export const a = 1;\n  const b = 2;\n}\nexport { Shop };')), ['const Shop.Till.a 2-2 +', 'const Shop.Till.b 3-3']);
  assert.deepEqual(brief(ts('namespace Shop { export const a = 1; }')), ['const Shop.a 1-1']);
  assert.deepEqual(brief(ts("declare global { interface Window { till: 1 } }\ndeclare module 'shop' { function sell(): void }")), ['type global.Window 1-1 +', 'function shop.sell 2-2 +']);
  assert.deepEqual(brief(ts('declare function sell(): void;\nexport declare const tax: number;')), ['function sell 1-1', 'const tax 2-2 +']);
  for (const [src, want] of [['() => 1', 'function'], ['function () {}', 'function'], ['class {}', 'class'], ['{ a: 1 }', 'const'], ['define({ a: 1 })', 'const']])
    assert.deepEqual(brief(ts(`export default ${src}`)), [`${want} default 1-1 +`], src);
});

test('a name exported further down is exported, with the names importers use', () => {
  const r = ts('class Till { open() {} private shut() {} }\nconst a = 1, b = 2, c = 3;\nexport { a, b as bee };\nexport default Till;\nexport type { c as sea, c };');
  assert.deepEqual(brief(r), ['class Till 1-1 + as default', 'method Till.open 1-1 +', 'method Till.shut 1-1', 'const a 2-2 +', 'const b 2-2 + as bee', 'const c 2-2 + as sea,c']);
  assert.equal(r.outside, 3, 'the export lists are neither leaves nor imports, and are counted');
  assert.deepEqual(brief(ts('function sell() {}\nexport = sell;')), ['function sell 1-1 + as default']);
  assert.deepEqual(brief(ts("const a = 1;\nexport { a } from './other';")), ['const a 1-1'], 'the a of another file');
});

test('names are never the grammar’s own keywords for an object: constructor, toString', () => {
  assert.deepEqual(brief(ts('const constructor = 1;\nconst toString = 2;\nexport { toString };')), ['const constructor 1-1', 'const toString 2-2 +']);
});

// ---------- signatures ----------
test('the signature changes with the declaration, not with its body, comments or layout', () => {
  const fn = 'export function sell(item: string, n = 1): number { return n; }';
  const same = ['function sell(item: string, n = 1): number { return 2; }', 'export function sell(\n  item: string, // the code\n  n = 1,\n): number {\n}', 'export default function sell(item: string, n = 1): number {}'];
  for (const s of same) assert.equal(sigOf(s, 'sell'), sigOf(fn, 'sell'), s);
  const other = ['export function sell(item: number, n = 1): number { return n; }', 'export async function sell(item: string, n = 1): number { return n; }', 'export function sell(item: string, n = 2): number { return n; }'];
  for (const s of other) assert.notEqual(sigOf(s, 'sell'), sigOf(fn, 'sell'), s);

  const pairs = [ // [a, b, same signature?]
    ['const f = (a: string) => a;', 'const f = (a: string) => { return 1; };', true],
    ['const f = (a: string) => a;', 'const f = (a: number) => a;', false],
    ['const f = memo((a: string) => a);', 'const f = memo((a: string) => 2);', true],
    ['const f: string = "a";', 'const f: string = "b";', true],
    ['const f: string = "a";', 'const f: number = 1;', false],
    ['const f = "a";', 'const f = "b";', false],
    ['let f = 1;', 'const f = 1;', false],
    ['interface f { a: string }', 'interface f {\n  /** doc */\n  a: string\n}', true],
    ['interface f { a: string }', 'interface f { a?: string }', false],
    ['class f { a() { return 1; } }', 'class f { b() {} }', true],
    ['class f {}', 'class f extends g {}', false],
    ['@A() export class f {}', '@B() export class f {}', false],
  ];
  for (const [a, b, eq] of pairs) assert.equal(sigOf(a, 'f') === sigOf(b, 'f'), eq, `${a} / ${b}`);
  const P = [
    ['def f(a: int) -> int:\n    return 1', 'def f(\n    a: int  # how many\n) -> int:\n    """Doc."""\n    return 2', true],
    ['def f(a): pass', '@cached\ndef f(a): pass', false],
    ['f: int = 1', 'f: int = 2', true],
    ['def f(a, b): pass', 'def f(\n    a,\n    b,\n): pass', true],
    ['f = (1, 2)', 'f = (1, 3)', false],
  ];
  for (const [a, b, eq] of P) assert.equal(sigOf(a, 'f', py) === sigOf(b, 'f', py), eq, `${a} / ${b}`);
});

// ---------- lines outside ----------
test('code outside leaves and imports is counted, and blank and comment lines are not code', () => {
  assert.equal(ts('// a\n/* b\n   c */\n\nconst a = 1; // d\n').outside, 0);
  assert.equal(ts("import './setup';\nstart();\nif (late) {\n  close();\n}\n").outside, 4);
  assert.equal(ts('const a = `\n// in a string\n`;\n').outside, 0);
  assert.equal(ts('const a = 1;\r\n\r\nstart();\r\n').outside, 1, 'Windows line ends');
  assert.equal(py('"""What this is."""\nimport os\nmain()\n').outside, 2, 'a docstring is a statement');
  assert.deepEqual(ts(''), { leaves: [], outside: 0, partial: false });
  assert.equal(ts('\uFEFFexport const a = "\u{1F600}";\nexport const b = 1;').leaves[1].line, 2);
});

test('a file with syntax the grammar does not know keeps the leaves around it, and says so', () => {
  const r = ts("export const a = 1;\nexport type * as shop from './shop';\nexport function sell() {}\n");
  assert.equal(r.partial, true);
  assert.ok(find(r, 'a').exported);
  assert.ok(find(r, 'sell').exported);
});

// ---------- the exports the scan already had ----------
/** The names other files can import, from the leaves: "name", or "name (default)" as extract.mjs marks one. */
const fromLeaves = (r) => new Set(r.leaves.filter((l) => l.exported && !['method', 'test'].includes(l.kind)).flatMap((l) => (l.as || [l.name]).map((x) => (x === 'default' && l.name !== x ? `${l.name} (default)` : x))));
const fromSymbols = (src, lang, file) => new Set(extract(src, lang, file).symbols.map((s) => (s.default ? `${s.name} (default)` : s.name)));
const onlyIn = (a, b) => [...a].filter((x) => !b.has(x)).sort();

test('the exported leaves and the scan’s symbols name the same things in the shop', () => {
  // the one difference in each: names out of a pattern in TypeScript, and values in Python
  const cases = [
    [TILL, 'typescript', 'till.ts', ['open', 'shut']],
    [SHELF, 'typescript', 'shelf.tsx', []],
    [STOCK, 'python', 'stock.py', ['Code', 'LIMIT', 'double']],
  ];
  for (const [src, lang, file, more] of cases) {
    const leaves = fromLeaves(readLeaves(src, grammarOf({ path: file, lang }))), symbols = fromSymbols(src, lang, file);
    assert.deepEqual(onlyIn(symbols, leaves), [], `${file}: in the symbols only`);
    assert.deepEqual(onlyIn(leaves, symbols), more, `${file}: in the leaves only`);
  }
});

test('where the leaves and the symbols disagree', () => {
  // [source, only in the leaves, only in the symbols]. If an upstream release changes one, update the row.
  const cases = [
    ['export const a = 1, b = 2;', ['b'], []],
    ['export const { a, b: c } = x;', ['a', 'c'], []],
    ['export default () => 1;', ['default'], []],
    ['export default { a: 1 };', ['default'], []],
    ['const a = 1; export const b = 2;', ['b'], []],
    ['export const \u00e9t\u00e9 = 1;', ['\u00e9t\u00e9'], []],
    ['function a() {}\nexport = a;', ['a (default)'], []],
    ['export const enum Size { Small }', ['Size'], ['enum']],
    ['type A = 1;\nexport { type A };', ['A'], ['type A']],
    ["import { a } from './a';\nexport { a };", [], ['a']],
    ["import a from './a';\nexport default a;", [], ['a (default)']],
    ['const a = 1;\nmodule.exports = a;', [], ['a (default)']],
    ['export namespace N {\n  export const a = 1;\n}', ['N.a'], ['a']],
    ['const text = `\nexport const a = 1;\n`;', [], ['a']],
  ];
  for (const [src, leaves, symbols] of cases) {
    const a = fromLeaves(ts(src)), b = fromSymbols(src, 'typescript', 'a.ts');
    assert.deepEqual([onlyIn(a, b), onlyIn(b, a)], [leaves, symbols], src);
  }
});

// ---------- the scan ----------
const FILES = {
  'web/till.ts': TILL,
  'web/shelf.tsx': SHELF,
  'web/price.ts': 'export const price = { open: 1, close: 2 };\n',
  'web/round.js': 'export function round(n) { return n; }\n',
  'web/till.test.ts': "import { Till } from './till';\nimport { test } from 'node:test';\ntest('opens', () => { new Till(1); });\n",
  'web/empty.ts': '',
  'web/bare.ts': '// nothing yet\n',
  'server/stock.py': STOCK,
  'README.md': '# Shop\n',
  'package.json': '{ "name": "shop" }\n',
};
const LANES = { project: { name: 'Shop', summary: 'A shop.' }, lanes: [{ id: 'web', label: 'Web', kind: 'ui' }], nodes: [] };
const scanText = (root) => fs.readFileSync(path.join(root, 'floorplan', '.cache', 'scan.json'), 'utf8');
const scanOf = (root) => JSON.parse(scanText(root));
/** The text of a scan without what differs from one run or folder to the next. */
const steady = (root) => scanText(root).replace(/"generatedAt":"[^"]*","root":"[^"]*","rootName":"[^"]*"/, '"generatedAt":"","root":"","rootName":""');

let root, plain, plainOut, lanes, lanesOut;
before(() => {
  root = makeProject(FILES);
  run('scan.mjs', root); // makes the map folder, which the scans after it list as skipped
  plainOut = run('scan.mjs', root);
  plain = steady(root);
  writeJson(path.join(root, 'floorplan', 'architecture.json'), LANES);
  lanesOut = run('scan.mjs', root);
  lanes = steady(root);
});
after(() => cleanup(root));

test('without lanes, scan.json is byte for byte what v0.11.0-es.2 writes', () => {
  // tests/fixtures/leaves/scan-es2.json is the scan of FILES by that release. An upstream release that changes
  // the scan changes it too: write it again from the merged scan, once the next test passes.
  assert.equal(plain, fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'leaves', 'scan-es2.json'), 'utf8').trimEnd());
  assert.doesNotMatch(plainOut, /LEAVES/);
  // the same with a map that has no lanes, and with an architecture.json that can't be read
  for (const arch of [JSON.stringify({ ...LANES, lanes: undefined }), '{ not json']) {
    fs.writeFileSync(path.join(root, 'floorplan', 'architecture.json'), arch);
    run('scan.mjs', root);
    assert.equal(steady(root), plain, arch);
  }
});

test('with lanes, the scan adds leaves and changes nothing else', () => {
  const s = JSON.parse(lanes), { leaves: marker, ...rest } = s;
  assert.deepEqual(marker, { version: LEAVES_VERSION, files: 7, count: 33, tests: 1, skipped: [], partial: [] });
  const byPath = new Map(s.files.map((f) => [f.path, f]));
  assert.equal(marker.count, s.files.reduce((n, f) => n + (f.leaves?.length || 0), 0));
  assert.deepEqual(byPath.get('web/till.ts').leaves, ts(TILL).leaves);
  assert.deepEqual([byPath.get('web/empty.ts').leaves, byPath.get('web/bare.ts').leaves, byPath.get('web/bare.ts').outside], [[], [], 0], 'read, and nothing in them');
  for (const p of ['web/round.js', 'README.md']) assert.ok(!('leaves' in byPath.get(p)) && !('outside' in byPath.get(p)), p);
  for (const l of s.files.flatMap((f) => f.leaves || [])) {
    assert.ok(LEAF_KINDS.includes(l.kind) && l.name && l.line >= 1 && l.end >= l.line && typeof l.exported === 'boolean' && /^[0-9a-f]{12}$/.test(l.sig), JSON.stringify(l));
  }
  for (const f of rest.files) { delete f.leaves; delete f.outside; }
  assert.equal(JSON.stringify(rest), plain);
  assert.match(lanesOut, /^LEAVES {2}33 declarations in 7 file\(s\), 1 of them test blocks$/m);
});

test('addLeaves gives a scan without leaves the ones the scan would have written', async () => {
  const fresh = JSON.parse(plain);
  const leaves = await addLeaves(root, fresh.files);
  // field order apart, which the scan decides
  assert.deepEqual({ ...fresh, leaves }, JSON.parse(lanes));
});

test('a file that changed or went away since the scan gets no leaves, and the marker says why', async () => {
  const r = makeProject({ 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 1;\n', 'c.ts': 'export const c = 1;\n', 'd.ts': '' });
  try {
    run('scan.mjs', r);
    const { files } = scanOf(r);
    fs.writeFileSync(path.join(r, 'a.ts'), 'export const a = 2;\n');
    fs.rmSync(path.join(r, 'b.ts'));
    fs.writeFileSync(path.join(r, 'd.ts'), 'export const d = 1;\n');
    files.find((f) => f.path === 'a.ts').leaves = [];
    const marker = await addLeaves(r, files);
    assert.deepEqual(marker.skipped, [{ path: 'a.ts', reason: 'changed' }, { path: 'b.ts', reason: 'unreadable' }, { path: 'd.ts', reason: 'changed' }]);
    assert.deepEqual(files.map((f) => f.leaves?.length), [undefined, undefined, 1, undefined]);
    for (const { reason } of marker.skipped) assert.ok(SKIPPED[reason]);
    assert.match(leafLines(marker)[1], /^ {2}! no leaves for 3 file\(s\): a\.ts \(changed since the scan\)/);
  } finally { cleanup(r); }
});

// ---------- hostile files ----------
const mb = (unit, n = 2) => unit.repeat(Math.floor((n * 1024 * 1024) / unit.length));

test('a scan with lanes gets through files built to stall or break the parser, and names them', () => {
  const r = makeProject({
    'deep.ts': `export const a = ${'{a:'.repeat(20000)}`,
    'closed.ts': `export const a = ${'['.repeat(5000)}${']'.repeat(5000)};\n`,
    'angles.ts': 'a<b,'.repeat(20000),
    'hidden.ts': "{a:'}',b:".repeat(20000),
    'line.ts': `export const a = "${mb('x', 1)}";\n`,
    'limit.ts': mb('export const f = (a: number) => { return a + 1; };\n'),
    'over.ts': mb('export const f = (a: number) => { return a + 1; };\n') + ' '.repeat(100),
    'unclosed.py': 'def f(:\n'.repeat(20000),
    'zzz.ts': 'export const fine = 1;\n',
  }, { arch: LANES });
  try {
    const out = run('scan.mjs', r), s = scanOf(r), of = (p) => s.files.find((f) => f.path === p);
    assert.deepEqual(s.leaves.skipped.map((x) => `${x.path} ${x.reason}`), ['angles.ts too-deep', 'closed.ts too-deep', 'deep.ts too-deep', 'hidden.ts too-deep', 'over.ts too-large', 'unclosed.py too-deep']);
    assert.equal(of('limit.ts').leaves.length, 41120);
    assert.equal(of('limit.ts').outside, 0);
    assert.equal(of('line.ts').leaves.length, 1);
    assert.equal(of('zzz.ts').leaves.length, 1, 'the files after them are read');
    assert.match(out, /! no leaves for 6 file\(s\): angles\.ts \(brackets nested too deep\)/);
  } finally { cleanup(r); }
});

test('ordinary nesting is under the limits, in and out of strings', () => {
  const n = MAX_NESTING - 10;
  assert.equal(ts(`const a = ${'['.repeat(n)}${']'.repeat(n)};`).leaves.length, 1);
  assert.equal(ts(`const a = 1;\n${'if (a < 2) go();\n'.repeat(MAX_ANGLES + 100)}`).leaves.length, 1, '"<" is counted by statement');
  assert.equal(readLeaves(`const A = () => <p>${'<b>x</b>'.repeat(MAX_ANGLES)}</p>;`, 'tsx').leaves.length, 1);
  assert.equal(ts(`const f = [${'(a) => a, '.repeat(MAX_ANGLES)}];`).leaves.length, 1);
  assert.equal(py(`a = [${'b < c, '.repeat(MAX_ANGLES + 100)}]`).leaves.length, 1, 'and not in Python');
});

test('text that overruns the parser’s stack costs the files after it their leaves, never the scan, and the scan says so', () => {
  // about 4,000 broken expressions in 20 KB, which no limit catches. In a process of its own: the parser is lost
  const r = makeProject({ 'a.ts': 'export const a = 1;\n', 'b.ts': '+<a>;'.repeat(4096), 'c.ts': 'export const c = 1;\n' }, { arch: LANES });
  try {
    const out = run('scan.mjs', r), s = scanOf(r);
    assert.deepEqual(s.files.filter((f) => f.leaves).map((f) => f.path), ['a.ts']);
    assert.deepEqual(s.leaves.skipped, [{ path: 'b.ts', reason: 'parser-failed' }, { path: 'c.ts', reason: 'parser-failed' }]);
    assert.match(out, /! no leaves for 2 file\(s\): b\.ts \(the parser failed\), c\.ts \(the parser failed\)/);
  } finally { cleanup(r); }
});

test('the end of the parser’s stack is where leaves.mjs looks for an overrun', () => {
  const at = (file, re) => +re.exec(fs.readFileSync(path.join(SKILL, ...file.split('/')), 'utf8'))[1];
  assert.equal(at('scripts/lib/leaves.mjs', /STACK_END = (\d+)/), at('assets/vendor/tree-sitter/web-tree-sitter.mjs', /___stack_low = (\d+)/));
});

test('a file that takes too long is given up, and the next one is read', async (t) => {
  const r = makeProject({ 'a.ts': mb('"', 0.5), 'b.ts': 'export const b = 1;\n' });
  try {
    const files = ['a.ts', 'b.ts'].map((p) => ({ path: p, category: 'code', lang: 'typescript' }));
    const { createHash } = await import('node:crypto');
    for (const f of files) f.h = createHash('sha1').update(fs.readFileSync(path.join(r, f.path), 'utf8')).digest('hex').slice(0, 12);
    const t0 = performance.now(), marker = await addLeaves(r, files);
    t.diagnostic(`0.5 MB of quotes: ${Math.round(performance.now() - t0)} ms`);
    // a machine fast enough to finish it is no failure
    if (marker.skipped.length) assert.deepEqual(marker.skipped, [{ path: 'a.ts', reason: 'too-slow' }]);
    assert.equal(files[1].leaves.length, 1);
  } finally { cleanup(r); }
});

test('describe blocks, namespaces and classes nested past any use do not stop the read', () => {
  assert.equal(ts(`${"describe('d', () => {".repeat(400)}it('x', () => {});${'});'.repeat(400)}`).leaves.length, 0);
  assert.equal(ts(`${'namespace A {'.repeat(900)}${'}'.repeat(900)}`).leaves.length, 0);
  assert.ok(py(`${Array.from({ length: 900 }, (_, i) => `${' '.repeat(i)}class A:\n`).join('')}${' '.repeat(900)}pass\n`).leaves.length < 100);
});
