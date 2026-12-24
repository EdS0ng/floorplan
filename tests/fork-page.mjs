// fp2 (fork): a built page's own code, run in Node with only the browser stood in for: its model, boards, layout,
// cards, panels, tooltips, search and moves, and the side-panel files 27-code.js and 28-calls.js as the page carries them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { SKILL, readGraph } from './helpers.mjs';

const { scriptBlocks } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const ELK = createRequire(import.meta.url)(path.join(SKILL, 'assets', 'vendor', 'elk.bundled.js'));

/**
 * Opens floorplan/index.html of a project. `G` replaces its graph, and `reply(url, options)` stands in for its server.
 * Returns the page's functions, and:
 *   board(id)     goes to a board and lays it out; resolves to the view
 *   went          what each call of go() was given
 *   search(text)  what the search list shows, as HTML
 *   context()     the heading of the board, as HTML
 *   sections(id)  what the two files add to the side panel of an item
 */
export function openPage(root, { technical = true, G = readGraph(root), reply = null, hash = '' } = {}) {
  const html = fs.readFileSync(path.join(root, 'floorplan', 'index.html'), 'utf8'), scripts = scriptBlocks(html).map((b) => b.body);
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `the page has "${from}" and "${to}"`); return html.slice(a, b); };
  const code = [
    cut('const h = (s) =>', '// ---------- when the browser says no'), cut('const symIcon = ', '\n'), cut('// ======================= model =======================', '// ======================= render ======================='),
    cut('function endpointsOf(e) {', '// ======================= right-click menus'), cut('function readHash() {', "window.addEventListener('popstate'"),
    cut('function reveal(item) {', '/** Moves the map just far'), cut('function applySelection() {', '// ======================= chrome'), cut('function renderContext() {', '/** On a phone the description folds'),
    cut('const EDITOR_SCHEMES = ', 'function renderPanel() {'), cut('function connections(item) {', '// ======================= search'), cut('const index = [', 'function openPalette() {'), cut('function runSearch() {', 'function setActive('),
  ].join('\n');
  const elements = new Map(), went = [], added = [];
  const $ = (q) => { if (!elements.has(q)) elements.set(q, { innerHTML: '', value: '', querySelectorAll: () => [] }); return elements.get(q); };
  const window = reply ? { FLOORPLAN_SERVER: { token: 'the-token' } } : {};
  const document = { body: { classList: { toggle() {} } }, head: { appendChild() {} }, createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: String(s).length * 7 }) }) }) };
  const browser = {
    G, $, window, document, location: { hash }, KINDS: ['import', 'http', 'call'], KIND_LABEL: { import: 'Imports', http: 'HTTP', call: 'Calls' }, METHODS: { GET: 1, POST: 1 }, PLAN: false, technical: () => technical,
    store: { get: (key, fallback) => fallback, set() {} }, svg: { classList: { add() {}, remove() {} } }, go: (to, how) => went.push([to, how]), centerOn: (id) => went.push(['center', id]), foldContext() {},
    dirname: (p) => path.posix.dirname(p), plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, fmt: String, clamp: (v, a, b) => Math.max(a, Math.min(b, v)), icon: () => '', iconI: () => '', elk: new ELK(),
  };
  const keys = Object.keys(browser), queryCode = scripts.find((s) => s.includes('function createGraphQuery('));
  const names = 'h, hk, info, buildView, layout, state, itemPanel, edgePanel, edgeTip, cardHTML, connectorHTML, cardTip, renderContext, readHash, reveal, applySelection, runSearch, index, files, parentOf, editorUrl, floorplanCalls';
  const page = new Function(...keys, `${queryCode}\nreturn (function () { 'use strict';\n${code}\nconst Q = createGraphQuery(G);\nreturn { ${names} }; })();`)(...keys.map((k) => browser[k]));
  window.Floorplan = { ...page, graph: G, exported: G.meta.exported || null, plural: browser.plural, select() {}, addPanelSection: (where, fn) => added.push(fn) };
  for (const n of ['27-code', '28-calls']) vm.runInNewContext(scripts.find((s) => s.startsWith(`/* ui/${n}.js */`)), { window, document, URLSearchParams, floorplanCalls: page.floorplanCalls, fetch: async (url, options) => reply(url, options) });
  return {
    ...page, went,
    async board(id) { page.state.container = id; const view = page.buildView(id); await page.layout(view); page.state.view = view; return view; },
    search(text) { $('#search').value = text; page.runSearch(); return $('#results').innerHTML; },
    context() { page.renderContext(); return $('#context').innerHTML; },
    sections: (id) => added.map((fn) => fn(id)).filter(Boolean),
  };
}
