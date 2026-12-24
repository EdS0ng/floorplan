// floorplan leaves (fp2): every declaration in a file, exported or not, for a map whose architecture.json
// declares "lanes". The scan's regexes (lib/extract.mjs) find what a file exports. This reads the whole file with
// the vendored tree-sitter parser, for TypeScript, TSX and Python. Other languages keep their exported symbols.
//
// addLeaves(root, files, opts) — the whole job: reads each file that has a grammar, writes `leaves` and `outside`
//                                on it, and returns the marker for scan.json's top-level "leaves". scan.mjs calls
//                                it, and build.mjs can call it on scan.files when a scan has no marker.
// readLeaves(src, grammar)     — the leaves of one source text. Await loadGrammars([grammar]) first.
// leafLines(marker)            — the LEAVES lines of a scan summary.
//
// On a file that was read (a file with a grammar that was not read has neither, and is in marker.skipped):
//   leaves:  [{ name, kind, line, end, exported, sig, as?, static? }], in file order, a class before its methods
//     name      a method is Class.method, a namespace member Space.name, a test "describe title > test title",
//               and a default export with no name is "default". A name never holds code: a title that is worked out
//               is "(computed)", what a template puts in is "${…}", and a member with such a key is "[…]"
//     kind      one of LEAF_KINDS
//     line, end first and last line, from 1, with the decorators and the `export`. Leaves can nest
//     exported  whether code outside the file can reach it
//     sig       hash of what the declaration offers, without comments or layout, and never of a value it is given:
//                 function, method   up to its body
//                 class              up to its body, then its fields that are not private: modifiers, name and type
//                 const              the name, `const` or `let`, and the type when one is written
//                 type               all of it
//                 test               its name
//               A default value of a parameter and an argument of a decorator are in it: they are written before the body
//     as        the names importers use, only when that is not just `name`: ["b"] for `export { a as b }`
//     static    true on a static method, and otherwise not there: a class can have two methods of one name
//   outside: how many lines of code are in no leaf and in no import
// The marker: { version, files, count, tests, skipped: [{ path, reason }], partial: [path] }. A reason is a key
// of SKIPPED. A partial file has syntax the grammar doesn't know, so some of its leaves may be missing.
//
// Nothing here can fail a scan: a file that can't be read this way gets no leaves, and the summary says so.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Parser, Language } from '../../assets/vendor/tree-sitter/web-tree-sitter.mjs';

/** Goes up when the same source would give other leaves, so a build can tell an old scan from a current one. */
export const LEAVES_VERSION = 3;
export const LEAF_KINDS = ['function', 'class', 'method', 'const', 'type', 'test'];

// ---------- limits ----------
// Real code is far below all of these. They are for generated files, and for files built to stall the parser.
/** Brackets left open at once. A few thousand overrun the parser's stack. */
export const MAX_NESTING = 1000;
/** "<" left open in one statement. Each may start type arguments, and the parser's memory grows with their square. */
export const MAX_ANGLES = 2000;
/** Parsing time: about ten times what real code takes. Per KB, so a scan's time stays in proportion to its files. */
const maxParseMs = (length) => 1000 + 5 * (length / 1024);
/** Parser memory. At 2 GB it can't grow and stops for good, so one file is given up well before that. */
const MAX_HEAP = 512 * 1024 * 1024;
/** Levels of describe blocks, namespaces, nested classes and patterns that are followed. */
const MAX_DEPTH = 64;
/** A name is cut here: test titles are free text, and each carries the titles around it. */
const MAX_NAME = 300;
/** Declarations in one file: one in every 100 bytes of the largest file a scan reads. Every name counts, also those in `as`. */
export const MAX_LEAVES = 20_000;
/** Declarations in one map, and characters in their names. scan.json and graph.json are each written as one string,
 *  which can't be longer than about 500 million characters. */
export const MAX_IN_ALL = 500_000;
const MAX_NAME_TEXT = 50_000_000;

const num = (x) => x.toLocaleString('en-US');
/** Why a file has no leaves, by the reason in the marker. */
export const SKIPPED = {
  'too-large': 'over the size limit of the scan',
  unreadable: 'could not be read',
  changed: 'changed since the scan',
  'outside-root': 'a link to a file outside the project',
  'too-deep': `left out as a precaution: over ${num(MAX_NESTING)} brackets open at once, also counting those in strings, comments and regular expressions`,
  'too-many-angles': `left out as a precaution: over ${num(MAX_ANGLES)} "<" with no ">" or ";" after them, also counting those in strings and comparisons`,
  'too-many': `over ${num(MAX_LEAVES)} declarations`,
  'too-many-in-all': 'the files before it reached the limit on declarations for one map',
  'too-slow': 'took too long to parse',
  'too-much-memory': 'needed too much memory to parse',
  'parser-failed': 'the parser failed',
};

const VENDOR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'vendor', 'tree-sitter');
export const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12); // the one scan.mjs uses for h and sig

// ---------- the parser ----------
const runtime = { printErr() {} }; // the runtime puts its memory (HEAPU8) on this object
const languages = new Map();
let starting = null, parser = null;
// The parser's stack is 64 KB and grows down towards its own data. Text it can't make sense of can overrun it,
// and what the parser says after that is worthless, whether it failed or not. So the last bytes of the stack
// hold a known value, looked at after each file. STACK_END is ___stack_low in the vendored web-tree-sitter.mjs.
const STACK_END = 16784, GUARD = 0xA5, GUARD_BYTES = 64;
const overrun = () => !!runtime.HEAPU8 && runtime.HEAPU8.subarray(STACK_END, STACK_END + GUARD_BYTES).some((b) => b !== GUARD);

/** The grammar for a file of the scan, or null. The scan gives .ts and .tsx one lang, and they need two grammars. */
export function grammarOf({ path: p, lang }) {
  if (lang === 'typescript') return /\.tsx$/i.test(p) ? 'tsx' : 'typescript';
  return lang === 'python' ? 'python' : null;
}

/** Starts the parser and loads the grammars named, each once in a process. */
export async function loadGrammars(names) {
  await (starting ??= Parser.init(runtime).then(() => runtime.HEAPU8?.fill(GUARD, STACK_END, STACK_END + GUARD_BYTES)));
  parser ??= new Parser();
  for (const g of names) if (!languages.has(g)) languages.set(g, await Language.load(path.join(VENDOR, `tree-sitter-${g}.wasm`)));
}

/** After a failure inside the parser: whether a new one can go on. It can when the last one only ran out of memory. */
function revived() {
  if (overrun()) return false;
  try {
    parser = new Parser();
    const [g] = languages.keys();
    return readLeaves(g === 'python' ? 'def ok(): pass\n' : 'function ok() {}\n', g).leaves[0]?.name === 'ok';
  } catch { return false; }
}

class Skip extends Error {
  constructor(reason) { super(SKIPPED[reason]); this.reason = reason; }
}

/** The reason when too many brackets are open at some point, or null. Reads every character, or skips strings and comments. */
function overOpen(src, angles, skipText) {
  let open = 0, angle = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (c === 40 || c === 91 || c === 123) { if (++open > MAX_NESTING) return 'too-deep'; } // ( [ {
    else if ((c === 41 || c === 93 || c === 125) && open) open--;
    else if (c === 60 && angles) { if (++angle > MAX_ANGLES) return 'too-many-angles'; }
    else if (c === 62 && angle && src.charCodeAt(i - 1) !== 61) angle--; // > but not =>
    else if (c === 59) angle = 0; // ;
    else if (skipText && (c === 34 || c === 39 || c === 96)) { // a string, to its quote or the end of the line
      for (i++; i < src.length && src.charCodeAt(i) !== c && (c === 96 || src.charCodeAt(i) !== 10); i++) if (src.charCodeAt(i) === 92) i++;
    } else if (skipText && c === 47 && (src[i + 1] === '/' || src[i + 1] === '*')) {
      const line = src[i + 1] === '/', end = src.indexOf(line ? '\n' : '*/', i + 2);
      if (end < 0) return null;
      i = line ? end : end + 1;
    }
  }
  return null;
}
// Both ways, because neither is a real lexer: a bracket in a comment can hide an open one from the first,
// and a quote in a regular expression can hide one from the second. So ordinary code with thousands of brackets in
// strings is left out too, and the reason says what was counted.
const tooDeep = (src, grammar) => overOpen(src, grammar !== 'python', false) || (grammar !== 'python' && overOpen(src, true, true));

/**
 * The leaves of `src`: { leaves, outside, partial }. Throws when the text can't be parsed within the limits.
 * `parseMs(length)` is the time that parsing may take; a test sets another.
 */
export function readLeaves(src, grammar, { parseMs = maxParseMs } = {}) {
  const deep = tooDeep(src, grammar);
  if (deep) throw new Skip(deep);
  parser.setLanguage(languages.get(grammar));
  const heap = () => runtime.HEAPU8?.length ?? 0;
  const maxHeap = Math.max(MAX_HEAP, heap()), stopAt = performance.now() + parseMs(src.length);
  let stopped = null;
  const progressCallback = () => {
    if (heap() > maxHeap) stopped = 'too-much-memory';
    else if (performance.now() > stopAt) stopped = 'too-slow';
    return stopped !== null;
  };
  const tree = parser.parse(src, null, { progressCallback });
  if (!tree) { parser.reset(); throw new Skip(stopped || 'parser-failed'); }
  try {
    const file = new SourceFile(src, tree.rootNode);
    if (grammar === 'python') pyBlock(file, tree.rootNode.namedChildren, { prefix: '', depth: 0, all: pyAll(file, tree.rootNode.namedChildren) });
    else tsBlock(file, tree.rootNode.namedChildren, { prefix: '', depth: 0 });
    const found = { ...file.finish(), partial: tree.rootNode.hasError };
    if (overrun()) throw new Skip('parser-failed');
    return found;
  } finally { tree.delete(); } // trees live in the parser's memory, which nothing else frees
}

// ---------- one file ----------
const cut = (s) => (s.length > MAX_NAME ? s.slice(0, MAX_NAME - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : s);

/**
 * A declaration's text with its layout taken out, so that writing it another way is not a new signature: a line
 * break, a trailing comma, ";" for "," between members, or a "|" or "&" before the first type of a list.
 */
const plain = (s) => s.replace(/\s+/g, ' ').replace(/ ?([^\w$ ]) ?/g, '$1').trim()
  .replace(/;/g, ',').replace(/,(?=[)\]}>])/g, '').replace(/,$/, '')
  .replace(/(=>|[=(<:,?[])[|&](?![|&=])/g, '$1').replace(/\bextends[|&]/g, 'extends ');
const signature = (s) => hash(plain(s));

class SourceFile {
  constructor(src, root) {
    this.src = src;
    // the same text with spaces for comments, so positions still fit
    let at = 0;
    const parts = [];
    for (const c of root.descendantsOfType(['comment', 'html_comment', 'hash_bang_line'])) {
      if (c.startIndex < at) continue;
      parts.push(src.slice(at, c.startIndex), src.slice(c.startIndex, c.endIndex).replace(/[^\n]/g, ' '));
      at = c.endIndex;
    }
    this.code = parts.join('') + src.slice(at);
    this.lines = this.code.split('\n');
    this.edges = new Int32Array(this.lines.length + 1); // +1 where a leaf or an import starts, -1 after its end
    this.found = [];
    this.exports = new Map(); // a name in the file -> the names it is exported by
  }

  /** The rows of [from, to], marked as accounted for. A node that ends at the start of a row doesn't reach it. */
  cover(from, to = from) {
    const start = from.startPosition.row, e = to.endPosition;
    const end = Math.max(start, e.column === 0 ? e.row - 1 : e.row);
    this.edges[start]++; this.edges[end + 1]--;
    return { line: start + 1, end: end + 1 };
  }

  /**
   * One leaf. `top` is the top-level name that has to be exported for others to reach it, `open` whether they
   * then can (false for a private member), and `free` that they can in any case. `as` is the name it is exported by
   * on the spot, and not by a list further down.
   */
  add({ name, kind, from, to, sig, top, open = true, free = false, own = false, as = null, fixed = false }) {
    if (!name) return; // a name the grammar made up to get past an error
    if (this.found.length >= MAX_LEAVES) throw new Skip('too-many');
    this.found.push({ name: cut(name), kind, ...this.cover(from, to), sig: signature(sig), top, open, free, own, as, fixed });
  }

  /** `name` is exported as `as`. */
  link(name, as) {
    if (!this.exports.has(name)) this.exports.set(name, new Set());
    this.exports.get(name).add(as);
  }

  /** The text of [from, to) without comments, for a signature. */
  text(from, to, before = '') { return before + this.code.slice(from, Math.max(from, to)); }

  finish() {
    let count = 0; // of names: many declarations of one name would each repeat all the names it is exported by
    const leaves = this.found.map(({ name, kind, line, end, sig, top, open, free, own, as: here, fixed }) => {
      const later = this.exports.get(top), names = here ? new Set([here, ...(later || [])]) : later;
      const as = own && names && !(names.size === 1 && names.has(top)) ? [...names].map(cut) : null;
      if ((count += as?.length || 1) > MAX_LEAVES) throw new Skip('too-many');
      return { name, kind, line, end, exported: free || (open && !!names), sig, ...(as ? { as } : {}), ...(fixed ? { static: true } : {}) };
    });
    let depth = 0, outside = 0;
    this.lines.forEach((l, i) => { depth += this.edges[i]; if (!depth && /\S/.test(l)) outside++; });
    return { leaves, outside };
  }
}

const field = (n, name) => n?.childForFieldName(name) ?? null;
const textOf = (f, n) => f.src.slice(n.startIndex, n.endIndex);
const hasToken = (n, type) => n.children.some((c) => c.type === type);
const isText = (n) => n?.type === 'string' || n?.type === 'template_string';
/** What a name says for an expression: a name goes on the map and into every copy of it, and code must not. */
const COMPUTED = '(computed)';
/** A string or a template as a name: without its quotes, and with "${…}" for what a template puts in. */
function titleOf(f, n) {
  if (n.type === 'identifier') return textOf(f, n);
  if (!isText(n)) return COMPUTED;
  let at = n.startIndex, t = '';
  for (const c of n.namedChildren) if (c.type === 'template_substitution') { t += `${f.src.slice(at, c.startIndex)}\${…}`; at = c.endIndex; }
  t += f.src.slice(at, n.endIndex);
  return t.slice(1, -1).replace(/\\(['"`\\])/g, '$1').replace(/\s+/g, ' ').trim();
}
/** The name of a class member: its own, or for a key in brackets `[key]`, and `[…]` when that is an expression. */
function memberName(f, n) {
  if (n.type !== 'computed_property_name') return isText(n) ? titleOf(f, n) : textOf(f, n);
  const key = n.namedChildren.find((c) => c.type !== 'comment');
  const plainKey = key && (['identifier', 'string', 'number'].includes(key.type) || (isText(key) && !key.namedChildren.some((c) => c.type === 'template_substitution')));
  return plainKey ? `[${textOf(f, key)}]` : '[…]';
}

// ---------- TypeScript and TSX ----------
const TS_FUNCTIONS = new Set(['arrow_function', 'function_expression', 'generator_function']);
const TS_WRAPPERS = new Set(['parenthesized_expression', 'as_expression', 'satisfies_expression', 'non_null_expression']);
/** Calls that take a function and give back something else: `const ids = rows.map((r) => r.id)` is a value. */
const NOT_WRAPPERS = new Set(['map', 'flatMap', 'filter', 'reduce', 'reduceRight', 'forEach', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'sort', 'toSorted', 'then', 'catch', 'finally']);
const TEST_CALLS = new Set(['it', 'test', 'specify', 'fit', 'xit', 'xtest', 'xspecify']);
const SUITE_CALLS = new Set(['describe', 'suite', 'context', 'fdescribe', 'xdescribe', 'xcontext']);
const TEST_FORMS = new Set(['only', 'skip', 'each', 'for', 'todo', 'concurrent', 'sequential', 'serial', 'parallel', 'shuffle', 'failing', 'fails', 'fixme', 'skipIf', 'runIf', 'todoIf', 'if', 'ignore', 'describe']);
/** Statements that can hold test blocks, but no top-level declaration. */
const TS_HOLDERS = new Set(['statement_block', 'if_statement', 'else_clause', 'for_statement', 'for_in_statement', 'try_statement']);

/** The expression inside brackets and type casts. */
function bare(n) {
  for (let i = 0; n && i < MAX_DEPTH; i++) {
    if (TS_WRAPPERS.has(n.type)) n = n.namedChildren.find((c) => c.type !== 'comment');
    else if (n.type === 'type_assertion') n = n.lastNamedChild;
    else break;
  }
  return n;
}

const argsOf = (call) => { const a = field(call, 'arguments'); return a?.type === 'arguments' ? a.namedChildren.filter((c) => c.type !== 'comment') : []; };

/** The function a value is: itself, or the first argument of the calls around it, as in memo(forwardRef(() => …)). */
function functionIn(value) {
  let n = bare(value);
  for (let i = 0; n && i < MAX_DEPTH; i++) {
    if (TS_FUNCTIONS.has(n.type)) return n;
    if (n.type !== 'call_expression') return null;
    const callee = field(n, 'function');
    if (callee?.type === 'member_expression' && NOT_WRAPPERS.has(field(callee, 'property')?.text)) return null;
    n = bare(argsOf(n)[0]);
  }
  return null;
}

/** Every name a pattern binds: `{ a, b: [c], ...d }` gives a, c and d. */
function boundNames(f, n, out = [], depth = 0) {
  if (!n || depth > MAX_DEPTH) return out;
  if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') out.push(textOf(f, n));
  else if (n.type === 'pair_pattern') boundNames(f, field(n, 'value'), out, depth + 1);
  else if (n.type === 'assignment_pattern' || n.type === 'object_assignment_pattern') boundNames(f, field(n, 'left'), out, depth + 1);
  else if (n.type === 'object_pattern' || n.type === 'array_pattern' || n.type === 'rest_pattern') for (const c of n.namedChildren) boundNames(f, c, out, depth + 1);
  return out;
}

/**
 * Statements. `sc` is where they are: prefix (the namespace, with its dot), top (the top-level name around them),
 * free (reachable without an export), ambient (`declare`, where every member is exported), tests (only test blocks
 * count here), titles (of the describe blocks around) and depth.
 */
function tsBlock(f, list, sc) {
  if (sc.depth > MAX_DEPTH) return;
  for (const n of list) tsStatement(f, n, sc);
}

/** One statement. `outer` is the `export` or `declare` statement around a declaration; `exp` is 'named' or 'default'. */
function tsStatement(f, n, sc, outer = n, exp = null) {
  const inside = (more) => ({ ...sc, ...more, depth: sc.depth + 1 });
  if (n.type === 'ERROR') return tsBlock(f, n.namedChildren, inside());
  if (n.type === 'expression_statement') {
    const e = n.firstNamedChild;
    if (e?.type === 'internal_module') return tsStatement(f, e, sc, outer, exp);
    return tsCall(f, e?.type === 'await_expression' ? e.firstNamedChild : e, n, sc);
  }
  if (TS_HOLDERS.has(n.type)) return tsBlock(f, n.namedChildren, inside({ tests: true }));
  if (sc.tests) return;

  // what a leaf of this statement needs for `exported`: at the top level its own name, in a namespace the namespace's.
  // An `export` in front counts for this leaf alone: a type and a value can have one name
  const leaf = (name, more) => {
    const own = !sc.prefix, reach = { top: sc.top ?? name, open: own || !!exp || !!sc.ambient, free: !!sc.free || (own && !!exp) };
    f.add({ name: sc.prefix + name, own, from: outer, ...reach, as: own && exp ? (exp === 'default' ? 'default' : name) : null, ...more });
    return reach;
  };
  const named = () => { const x = field(n, 'name'); return x ? textOf(f, x) : exp === 'default' ? 'default' : ''; };
  const upTo = (body) => (body ? body.startIndex : n.endIndex);

  switch (n.type) {
    case 'import_statement': case 'import_alias':
      f.cover(outer);
      return;

    case 'export_statement': {
      if (field(n, 'source')) { f.cover(n); return; }
      const declared = field(n, 'declaration');
      if (declared) return tsStatement(f, declared, sc, n, hasToken(n, 'default') ? 'default' : 'named');
      const value = field(n, 'value');
      if (value) return tsDefault(f, n, value, sc);
      if (sc.prefix) return;
      const list = n.namedChildren.find((c) => c.type === 'export_clause');
      for (const s of list?.namedChildren || []) {
        const name = field(s, 'name');
        if (name) f.link(textOf(f, name), textOf(f, field(s, 'alias') || name));
      }
      if (hasToken(n, '=') && n.lastNamedChild?.type === 'identifier') f.link(textOf(f, n.lastNamedChild), 'default');
      return;
    }

    case 'ambient_declaration': {
      const d = n.namedChildren.find((c) => c.type !== 'comment');
      if (d?.type === 'statement_block') return tsBlock(f, d.namedChildren, inside({ prefix: 'global.', free: true, ambient: true })); // declare global
      if (d) tsStatement(f, d, { ...sc, ambient: true }, outer, exp);
      return;
    }

    // a namespace has no kind of its own: its members are leaves, and its first and last line are outside them
    case 'internal_module': case 'module': {
      const name = field(n, 'name'), body = field(n, 'body');
      if (!name || !body) return;
      const quoted = name.type === 'string', t = quoted ? titleOf(f, name) : textOf(f, name);
      const top = sc.top ?? /^[^.\s]*/.exec(t)[0];
      if (!sc.prefix && exp) f.link(top, top);
      const reach = !sc.prefix || !!exp || !!sc.ambient;
      if (!reach) return tsBlock(f, body.namedChildren, inside({ prefix: cut(sc.prefix + t) + '.', top: '', free: false }));
      return tsBlock(f, body.namedChildren, inside({ prefix: cut(sc.prefix + t) + '.', top, free: sc.free || quoted }));
    }

    case 'function_declaration': case 'generator_function_declaration': case 'function_signature':
      leaf(named(), { kind: 'function', sig: f.text(n.startIndex, upTo(field(n, 'body'))) });
      return;

    case 'interface_declaration': case 'type_alias_declaration': case 'enum_declaration':
      leaf(named(), { kind: 'type', sig: f.text(n.startIndex, n.endIndex) });
      return;

    case 'class_declaration': case 'abstract_class_declaration': {
      const name = named(), body = field(n, 'body');
      const reach = leaf(name, { kind: 'class', sig: f.text(n.startIndex, upTo(body), decorators(f, outer)) + tsFields(f, body) });
      tsMembers(f, body, sc.prefix + name, reach);
      return;
    }

    case 'lexical_declaration': case 'variable_declaration': {
      const all = n.namedChildren.filter((c) => c.type === 'variable_declarator');
      const word = `${n.firstChild.type} `; // const, let or var
      all.forEach((d, i) => {
        // the first one takes the words before it and the last one what follows, so no line is left over
        const range = { from: i ? d : outer, to: i < all.length - 1 ? d : outer };
        const name = field(d, 'name'), value = field(d, 'value');
        const fn = name?.type === 'identifier' ? functionIn(value) : null;
        const cls = !fn && name?.type === 'identifier' && bare(value)?.type === 'class' ? bare(value) : null;
        const type = field(d, 'type'), body = field(fn || cls || d, 'body');
        const code = fn || cls ? f.text(d.startIndex, body?.startIndex ?? d.endIndex, word) + tsFields(f, cls && body) : null;
        for (const x of boundNames(f, name)) {
          const reach = leaf(x, { kind: fn ? 'function' : cls ? 'class' : 'const', sig: code ?? word + x + (type ? f.text(type.startIndex, type.endIndex) : ''), ...range });
          if (cls) tsMembers(f, body, sc.prefix + x, reach);
        }
      });
      return;
    }
    default:
  }
}

/** The decorators written before `export`, which belong to the class after it. */
const decorators = (f, outer) => (outer.type === 'export_statement' ? outer.namedChildren.filter((c) => c.type === 'decorator').map((d) => `${f.code.slice(d.startIndex, d.endIndex)} `).join('') : '');

/** `export default <expression>`. A plain name is not a declaration: it says that name is the default export. */
function tsDefault(f, n, value, sc) {
  if (sc.prefix) return;
  const v = bare(value);
  if (v?.type === 'identifier') { f.link(textOf(f, v), 'default'); return; }
  const fn = functionIn(value), cls = v?.type === 'class' ? v : null, body = fn ? field(fn, 'body') : cls && field(cls, 'body');
  const reach = { top: 'default', open: true, free: true };
  const sig = fn || cls ? f.text(value.startIndex, body ? body.startIndex : value.endIndex, decorators(f, n)) + tsFields(f, cls && body) : 'export default';
  f.add({ name: 'default', kind: fn ? 'function' : cls ? 'class' : 'const', from: n, sig, ...reach });
  if (cls) tsMembers(f, body, 'default', reach);
}

const isPrivate = (member, name) => name?.type === 'private_property_identifier' || member.namedChildren.some((c) => c.type === 'accessibility_modifier' && c.text === 'private');

/** What the fields of a class add to its signature: modifiers, name and type of each, and no value. In any order. */
function tsFields(f, body) {
  const out = [];
  for (const m of body?.namedChildren || []) {
    if (m.type === 'index_signature') { out.push(f.text(m.startIndex, m.endIndex)); continue; }
    const name = field(m, 'name');
    if (m.type !== 'public_field_definition' || !name || isPrivate(m, name) || functionIn(field(m, 'value'))) continue;
    const parts = [];
    for (const c of m.children) {
      if (c.type === '=') break;
      if (c.type !== 'decorator') parts.push(c.id === name.id ? memberName(f, name) : f.text(c.startIndex, c.endIndex));
    }
    out.push(parts.join(' '));
  }
  return out.length ? `{${out.sort().join(',')}}` : '';
}

/** The members of a class that hold code. Its other properties have no leaf: their lines are in the class's. */
function tsMembers(f, body, owner, { top, open, free }, depth = 0) {
  if (!body || !owner || depth > MAX_DEPTH) return;
  let first = null; // the first decorator before a method, which the grammar puts beside it
  for (const m of body.namedChildren) {
    if (m.type === 'comment') continue;
    if (m.type === 'decorator') { first ??= m; continue; }
    const from = first ?? m;
    first = null;
    if (m.type === 'ERROR') { tsMembers(f, m, owner, { top, open, free }, depth + 1); continue; }
    const fn = m.type === 'public_field_definition' ? functionIn(field(m, 'value')) : null;
    if (!fn && !['method_definition', 'method_signature', 'abstract_method_signature'].includes(m.type)) continue;
    const name = field(m, 'name');
    if (!name || name.startIndex === name.endIndex) continue;
    const hidden = isPrivate(m, name);
    const end = field(fn || m, 'body');
    f.add({ name: `${cut(owner)}.${memberName(f, name)}`, kind: 'method', from, to: m, sig: f.text(from.startIndex, end ? end.startIndex : m.endIndex), top, open: open && !hidden, free: free && !hidden, fixed: hasToken(m, 'static') });
  }
}

/** What a call to a test framework is: { suite } for describe and its forms, a test otherwise, or null. `deno`: Deno.test. */
function testCall(callee) {
  let suite = false, todo = false;
  for (let n = callee, i = 0; n && i < 8; i++) {
    if (n.type === 'identifier') return TEST_CALLS.has(n.text) || SUITE_CALLS.has(n.text) ? { suite: suite || SUITE_CALLS.has(n.text), todo } : null;
    if (n.type === 'member_expression') {
      const form = field(n, 'property')?.text;
      if (form === 'test' && field(n, 'object')?.type === 'identifier' && field(n, 'object').text === 'Deno') return { suite: false, todo, deno: true };
      if (!TEST_FORMS.has(form)) return null;
      if (form === 'describe') suite = true;
      if (form === 'todo') todo = true;
      n = field(n, 'object');
    } else if (n.type === 'call_expression') n = field(n, 'function'); // test.each([…])('title', …)
    else return null;
  }
  return null;
}

/** A call that is a statement: a test block, a describe block, or a loop that may hold them. */
function tsCall(f, call, stmt, sc) {
  if (call?.type !== 'call_expression') return;
  const callee = field(call, 'function'), args = argsOf(call);
  const fn = args.find((a) => TS_FUNCTIONS.has(a.type)), body = fn && field(fn, 'body');
  const into = (titles) => { if (body?.type === 'statement_block') tsBlock(f, body.namedChildren, { ...sc, tests: true, titles, depth: sc.depth + 1 }); };
  const what = testCall(callee);
  if (!what) {
    if (callee?.type === 'member_expression' && field(callee, 'property')?.text === 'forEach') into(sc.titles);
    return;
  }
  let first = bare(args[0]), whole = false; // whole: Deno.test({ name: 'title', fn() {} }) and Deno.test(function title() {})
  if (what.deno && (first?.type === 'object' || first === fn)) {
    first = first === fn ? field(fn, 'name') : field(first.namedChildren.find((c) => c.type === 'pair' && /^(['"]?)name\1$/.test(field(c, 'key')?.text)), 'value');
    whole = true;
  }
  if (!first || first === fn) return;
  const title = cut((sc.titles ? `${sc.titles} > ` : '') + titleOf(f, first));
  if (what.suite) return into(title);
  if (!fn && !whole && !(isText(first) && (args.length > 1 || what.todo))) return;
  f.add({ name: title, kind: 'test', from: stmt, sig: title, open: false });
}

// ---------- Python ----------
/** Statements whose blocks are in the scope around them, so what they declare is top-level too. */
const PY_HOLDERS = new Set(['if_statement', 'try_statement', 'with_statement', 'for_statement', 'while_statement', 'block', 'elif_clause', 'else_clause', 'except_clause', 'except_group_clause', 'finally_clause', 'ERROR']);
const PY_PATTERNS = new Set(['pattern_list', 'tuple_pattern', 'list_pattern', 'list_splat_pattern']);

function pyNames(f, n, out = [], depth = 0) {
  if (!n || depth > MAX_DEPTH) return out;
  if (n.type === 'identifier') out.push(textOf(f, n));
  else if (PY_PATTERNS.has(n.type)) for (const c of n.namedChildren) pyNames(f, c, out, depth + 1);
  return out;
}

/**
 * Python has no export. For a function, a class or a type the rule is the one lib/extract.mjs uses for symbols: a name
 * that starts with no "_". By that rule every `logger = …` would be one, so a value is only when __all__ lists it.
 */
const pyOpen = (name) => !name.startsWith('_');

/** The names in a module's __all__: every string in the statements that set or extend it. */
function pyAll(f, list, out = new Set(), depth = 0) {
  if (depth > MAX_DEPTH) return out;
  for (const n of list) {
    if (PY_HOLDERS.has(n.type)) pyAll(f, n.namedChildren, out, depth + 1);
    else if (n.type === 'expression_statement' && /^__all__\b/.test(textOf(f, n))) for (const s of n.descendantsOfType('string_content')) out.add(textOf(f, s));
  }
  return out;
}

/** The names an assignment binds, also `a = b = 1` and `a, b = 1, 2`. */
function pyBound(f, assignment) {
  const names = [];
  for (let x = assignment, i = 0; x?.type === 'assignment' && i < MAX_DEPTH; i++, x = field(x, 'right')) pyNames(f, field(x, 'left'), names);
  return names;
}
const pyType = (f, assignment) => { const t = field(assignment, 'type'); return t ? `:${f.text(t.startIndex, t.endIndex)}` : ''; };

/** What the fields of a class add to its signature: those with a type, and the names of an enum, in their order. */
function pyFields(f, list, isEnum, depth = 0) {
  if (depth > MAX_DEPTH) return [];
  return list.flatMap((n) => {
    if (PY_HOLDERS.has(n.type)) return pyFields(f, n.namedChildren, isEnum, depth + 1);
    const a = n.type === 'expression_statement' ? n.firstNamedChild : null;
    if (a?.type !== 'assignment' || !(isEnum || field(a, 'type'))) return [];
    return pyBound(f, a).filter(pyOpen).map((name) => name + pyType(f, a));
  });
}

/** Statements. `sc`: prefix (the class, with its dot), open (whether that class can be reached), tests (it holds tests), all (what __all__ lists). */
function pyBlock(f, list, sc) {
  if (sc.depth > MAX_DEPTH) return;
  for (const n of list) {
    if (PY_HOLDERS.has(n.type)) { pyBlock(f, n.namedChildren, { ...sc, depth: sc.depth + 1 }); continue; }
    const inClass = !!sc.prefix;
    switch (n.type) {
      case 'import_statement': case 'import_from_statement': case 'future_import_statement':
        if (!inClass) f.cover(n);
        break;
      case 'function_definition': pyDefinition(f, n, n, sc); break;
      case 'class_definition': pyDefinition(f, n, n, sc); break;
      case 'decorated_definition': { const d = field(n, 'definition'); if (d) pyDefinition(f, d, n, sc); break; }
      case 'type_alias_statement': {
        if (inClass) break;
        const name = /^\w+/.exec(textOf(f, field(n, 'left') || n))?.[0] || ''; // `type Pair[T] = …` is Pair
        f.add({ name, kind: 'type', from: n, sig: f.text(n.startIndex, n.endIndex), free: pyOpen(name) });
        break;
      }
      case 'expression_statement': {
        const a = n.firstNamedChild;
        if (inClass || a?.type !== 'assignment') break;
        const value = field(a, 'right'), lambda = value?.type === 'lambda' ? value : null;
        const code = lambda ? f.text(a.startIndex, field(lambda, 'body')?.startIndex ?? a.endIndex) : null;
        for (const name of pyBound(f, a)) f.add({ name, kind: lambda ? 'function' : 'const', from: n, sig: code ?? name + pyType(f, a), free: sc.all.has(name) });
        break;
      }
      default:
    }
  }
}

function pyDefinition(f, n, outer, sc) {
  const id = field(n, 'name'), body = field(n, 'body'), name = id ? textOf(f, id) : '';
  if (!name) return;
  const inClass = !!sc.prefix, isClass = n.type === 'class_definition';
  const free = inClass ? sc.open && (pyOpen(name) || /^__\w+__$/.test(name)) : pyOpen(name); // __init__ is part of what a class offers
  const isTest = !isClass && name.startsWith('test_') && (!inClass || sc.tests);
  const bases = field(n, 'superclasses')?.namedChildren || [];
  const fields = isClass && body ? pyFields(f, body.namedChildren, bases.some((b) => /(^|\.)\w*(Enum|Flag)$/.test(textOf(f, b)))) : [];
  const sig = isTest ? sc.prefix + name : f.text(outer.startIndex, body ? body.startIndex : n.endIndex) + (fields.length ? `{${fields.join(',')}}` : '');
  f.add({ name: sc.prefix + name, kind: isClass ? 'class' : isTest ? 'test' : inClass ? 'method' : 'function', from: outer, sig, free });
  if (!isClass || !body) return;
  const tests = name.startsWith('Test') || bases.some((b) => /(^|\.)\w*TestCase$/.test(textOf(f, b)));
  pyBlock(f, body.namedChildren, { ...sc, prefix: `${cut(sc.prefix + name)}.`, open: free, tests, depth: sc.depth + 1 });
}

// ---------- the files of a scan ----------
/**
 * Reads the leaves of every file in `files` that has a grammar, from under `root`, and writes them on the file
 * objects. `files` are the scan's, while it runs or from scan.json: { path, category, lang, h, tooLarge }.
 * Returns the marker (see the top of this file). A test sets other limits: `maxInAll` and readLeaves' `parseMs`.
 */
export async function addLeaves(root, files, { maxInAll = MAX_IN_ALL, ...limits } = {}) {
  const marker = { version: LEAVES_VERSION, files: 0, count: 0, tests: 0, skipped: [], partial: [] };
  const todo = files.filter((f) => f.category === 'code' && grammarOf(f));
  const skip = (f, reason) => { delete f.leaves; delete f.outside; marker.skipped.push({ path: f.path, reason }); };
  // `dead`: the parser is of no use any more. Another would need a second copy of its module, through an import() with
  // a made-up address, and the supply-chain rules allow no import() (tests/supply-chain.test.mjs)
  let dead = false, full = false, nameText = 0, realRoot = null;
  try { realRoot = fs.realpathSync(root); } catch {}
  if (todo.length) try { await loadGrammars(new Set(todo.map(grammarOf))); } catch { dead = true; }
  for (const f of todo) {
    if (f.tooLarge) { skip(f, 'too-large'); continue; }
    if (full) { skip(f, 'too-many-in-all'); continue; }
    if (dead) { skip(f, 'parser-failed'); continue; }
    let src;
    try {
      const real = fs.realpathSync(path.join(root, f.path)), rel = path.relative(realRoot, real);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) { skip(f, 'outside-root'); continue; }
      src = fs.readFileSync(real, 'utf8');
    } catch { skip(f, 'unreadable'); continue; }
    if (f.h ? hash(src) !== f.h : src.length) { skip(f, 'changed'); continue; } // the scan gives an empty file no h
    try {
      const { leaves, outside, partial } = readLeaves(src, grammarOf(f), limits);
      nameText = leaves.reduce((n, l) => n + l.name.length + (l.as?.join('').length || 0), nameText);
      if (marker.count + leaves.length > maxInAll || nameText > MAX_NAME_TEXT) { full = true; skip(f, 'too-many-in-all'); continue; }
      f.leaves = leaves; f.outside = outside;
      marker.files++; marker.count += leaves.length;
      for (const l of leaves) if (l.kind === 'test') marker.tests++;
      if (partial) marker.partial.push(f.path);
    } catch (e) {
      if (overrun() || e?.name === 'RuntimeError') dead = !revived();
      skip(f, e instanceof Skip ? e.reason : 'parser-failed');
    }
  }
  return marker;
}

/** What the scan says about the leaves. */
export function leafLines(marker) {
  const { files, count, tests, skipped, partial } = marker;
  const some = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` … and ${list.length - 5} more` : ''}`;
  const out = [`LEAVES  ${num(count)} declarations in ${num(files)} file(s), ${num(tests)} of them test blocks`];
  if (skipped.length) out.push(`  ! no leaves for ${skipped.length} file(s): ${some(skipped.map((s) => `${s.path} (${SKIPPED[s.reason]})`))}`);
  if (partial.length) out.push(`  ${partial.length} file(s) with syntax the parser doesn't know, so a declaration may be missing: ${some(partial)}`);
  return out;
}
