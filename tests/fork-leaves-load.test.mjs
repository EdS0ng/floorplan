// fp2 4.0: do the vendored tree-sitter runtime and grammars load in Node, with nothing installed? The function
// leaves (step 4.1) rest on them. This runs the real files from assets/vendor/tree-sitter/: web-tree-sitter
// 0.27.3 with the TypeScript, TSX and Python grammars.
//
// The answer is yes, as published on npm, with no rebuild. Three things to know before building on it:
// - The runtime is an ES module that npm ships as web-tree-sitter.js. It is vendored as .mjs, with the same
//   bytes. This repo's package.json has no "type", so Node 18 reads a .js file as CommonJS and rejects it.
// - The runtime finds web-tree-sitter.wasm beside itself, through import.meta.url. A grammar loads from a path.
// - The runtime can run JavaScript embedded in a grammar file, through eval. These grammars embed none, and a
//   test below says so. A new grammar file has to pass it too.
//
// The timings are printed, not asserted, because they depend on the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { SKILL } from './helpers.mjs';

const DIR = path.join(SKILL, 'assets', 'vendor', 'tree-sitter');
const GRAMMARS = ['typescript', 'tsx', 'python'];
const grammarFile = (g) => path.join(DIR, `tree-sitter-${g}.wasm`);
const ms = (n) => `${n.toFixed(1)} ms`;
async function timed(fn) {
  const t0 = performance.now();
  const value = await fn();
  return { value, took: performance.now() - t0 };
}

// loaded once for the whole file, as the scan will do, so the first test to ask pays for it and has the numbers
let loading;
const load = () => loading ??= (async () => {
  const mod = await timed(() => import(pathToFileURL(path.join(DIR, 'web-tree-sitter.mjs')).href));
  const { Parser, Language } = mod.value;
  const init = await timed(() => Parser.init());
  const parsers = {}, took = { import: mod.took, init: init.took };
  for (const g of GRAMMARS) {
    const lang = await timed(() => Language.load(grammarFile(g)));
    took[g] = lang.took;
    parsers[g] = new Parser();
    parsers[g].setLanguage(lang.value);
  }
  return { ...mod.value, parsers, took };
})();

/** Parses `src` and hands the tree to `look`, then frees it: trees live in WASM memory, not on the JS heap. */
async function parse(g, src, look) {
  const { parsers } = await load();
  const { value: tree, took } = await timed(() => parsers[g].parse(src));
  try { return { found: look(tree.rootNode), took }; } finally { tree.delete(); }
}

const FIXTURES = {
  typescript: {
    src: `import { price } from './price';

export interface Basket { items: string[]; total?: number }
export type Id = string | number;
export enum Size { Small, Large }

const LIMIT = 10;
export const count = (b: Basket): number => b.items.length;

export async function checkout<T extends Basket>(basket: T): Promise<number> {
  const cast = <number>basket.total;
  return cast ?? price(basket);
}

export class Till {
  #open = false;
  constructor(private readonly id: Id) {}
  get open(): boolean { return this.#open; }
  static of(id: Id) { return new Till(id); }
}
`,
    top: ['import_statement', 'export_statement', 'export_statement', 'export_statement', 'lexical_declaration', 'export_statement', 'export_statement', 'export_statement'],
    inside: ['interface_declaration', 'type_alias_declaration', 'enum_declaration', 'arrow_function', 'function_declaration', 'class_declaration', 'method_definition', 'type_assertion'],
  },
  tsx: {
    src: `import { useState } from 'react';

interface Props { label: string; onPick?: (n: number) => void }

export function Counter({ label, onPick }: Props) {
  const [n, setN] = useState<number>(0);
  return <button onClick={() => { setN(n + 1); onPick?.(n); }}>{label}: {n}</button>;
}

const List = ({ rows }: { rows: string[] }) => <>{rows.map((r) => <Counter key={r} label={r} />)}</>;

export default List;
`,
    top: ['import_statement', 'interface_declaration', 'export_statement', 'lexical_declaration', 'export_statement'],
    inside: ['function_declaration', 'arrow_function', 'jsx_element', 'jsx_self_closing_element'],
  },
  python: {
    src: `from dataclasses import dataclass
import asyncio

LIMIT = 10


@dataclass
class Basket:
    items: list[str]

    def count(self) -> int:
        return len(self.items)


async def checkout(basket: Basket) -> int:
    await asyncio.sleep(0)
    return basket.count()


def test_checkout():
    assert asyncio.run(checkout(Basket(["pear"]))) == 1
`,
    top: ['import_from_statement', 'import_statement', 'expression_statement', 'decorated_definition', 'function_definition', 'function_definition'],
    inside: ['decorator', 'class_definition'],
  },
};

test('the tree-sitter runtime and each grammar load from the vendored files', async (t) => {
  const { parsers, took, MIN_COMPATIBLE_VERSION, LANGUAGE_VERSION } = await load();
  for (const g of GRAMMARS) {
    const { abiVersion } = parsers[g].language;
    assert.ok(abiVersion >= MIN_COMPATIBLE_VERSION && abiVersion <= LANGUAGE_VERSION, `${g}: grammar ABI ${abiVersion}, runtime takes ${MIN_COMPATIBLE_VERSION} to ${LANGUAGE_VERSION}`);
  }
  t.diagnostic(`load, once per process: ${Object.entries(took).map(([k, v]) => `${k} ${ms(v)}`).join(', ')}; together ${ms(Object.values(took).reduce((a, b) => a + b))}`);
});

for (const [g, { src, top, inside }] of Object.entries(FIXTURES)) {
  test(`the ${g} grammar parses a file with no error and names its top-level declarations`, async (t) => {
    const { found, took } = await parse(g, src, (root) => ({
      error: root.hasError,
      tree: root.toString(),
      top: root.namedChildren.map((n) => n.type),
      inside: inside.filter((type) => root.descendantsOfType(type).length),
      last: src.slice(root.lastNamedChild.startIndex, root.lastNamedChild.endIndex),
    }));
    assert.equal(found.error, false, found.tree);
    assert.deepEqual(found.top, top);
    assert.deepEqual(found.inside, inside);
    assert.ok(src.trimEnd().endsWith(found.last), 'positions point into the source');
    t.diagnostic(`${g} fixture, ${src.split('\n').length - 1} lines: first parse ${ms(took)}`);
  });
}

test('a syntax error is reported, so a clean tree means something', async () => {
  for (const [g, src] of [['typescript', 'export function (\n'], ['tsx', 'const a = <b>;\n'], ['python', 'def f(:\n']]) {
    assert.equal((await parse(g, src, (root) => root.hasError)).found, true, g);
  }
});

test('positions count JavaScript string units, so a slice of the source works after an emoji', async () => {
  const src = "const a = '\u{1F600}\u00e9';\nfunction after() {}\n";
  const { found } = await parse('typescript', src, (root) => { const n = root.lastNamedChild; return [src.slice(n.startIndex, n.endIndex), n.startPosition.row]; });
  assert.deepEqual(found, ['function after() {}', 1]);
});

test('no grammar file embeds JavaScript for the runtime to run', () => {
  for (const g of GRAMMARS) {
    const names = WebAssembly.Module.exports(new WebAssembly.Module(fs.readFileSync(grammarFile(g)))).map((e) => e.name);
    assert.ok(names.includes(`tree_sitter_${g}`), `${g}: ${names}`);
    assert.deepEqual(names.filter((n) => /em_js|em_asm/.test(n)), [], g);
  }
});

test('a source of 2,000 lines parses, with every declaration in the tree', async (t) => {
  // ten lines a block, 200 blocks
  const block = (i) => `export interface Order${i} { id: string; lines: number[] }

export async function total${i}(order: Order${i}, rate = 1.2): Promise<number> {
  const sum = order.lines.filter((n) => n > ${i}).reduce((a, b) => a + b, 0);
  if (sum > 100) {
    return Math.round(sum * rate);
  }
  return sum ? sum : \`none \${order.id}\`.length;
}
`;
  const src = Array.from({ length: 200 }, (_, i) => block(i)).join('\n');
  const lines = src.split('\n').length;
  for (const g of ['typescript', 'tsx']) {
    const runs = [];
    for (let i = 0; i < 5; i++) {
      const walk = {};
      const { found, took } = await parse(g, src, (root) => {
        const t0 = performance.now();
        const names = root.namedChildren.map((n) => n.namedChildren[0].childForFieldName('name').text);
        walk.took = performance.now() - t0;
        return { error: root.hasError, names };
      });
      assert.equal(found.error, false);
      assert.equal(found.names.length, 400);
      assert.equal(found.names.at(-1), 'total199');
      runs.push({ parse: took, walk: walk.took });
    }
    const mid = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[2];
    t.diagnostic(`${g}, ${lines} lines, ${Math.round(src.length / 1024)} KB: first parse ${ms(runs[0].parse)}, median of 5 ${ms(mid('parse'))} (${(mid('parse') / lines * 1000).toFixed(1)} µs a line), reading 400 top-level names ${ms(mid('walk'))}`);
  }
});
