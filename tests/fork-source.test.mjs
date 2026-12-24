// fp2 (fork): the code panel (plan 1b, step 4.3). The map's server hands the page the text of one file at a time
// (assets/source.mjs), only a file on the map, inside the project, that isn't a settings file or named for secrets; and
// the side panel shows it as text (assets/ui/27-code.js). The map itself, an exported copy and the --artifact copy never
// hold any of it. Everything here is a made-up kite shop; nothing secret-looking is committed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { SKILL, lib, makeProject, run, scanAndBuild, readGraph, cleanup } from './helpers.mjs';

const { startScript } = await lib('program.mjs');
const { LIMITS, NEVER_QUOTE, isPrivate, readSource } = await import(new URL('../skills/floorplan/assets/source.mjs', import.meta.url));
const { policyFor, scriptBlocks } = await import(new URL('../skills/floorplan/assets/page-safety.mjs', import.meta.url));
const UI = fs.readFileSync(path.join(SKILL, 'assets', 'ui', '27-code.js'), 'utf8');

// ---------- the shop ----------
const RLO = '\u202E', MARKUP = '<img src=x onerror=alert(1)></pre><script>alert(2)</script>';
const INSIDE = 'only-in-the-body-of-a-function'; // in the code, and in nothing the map says about it
const KITE = `import { size } from './size';\n\n/** Flies it. */\nexport function fly(n: number) {\n  const note = '${INSIDE}';\n  return note + size(n);\n}\nconst tail = 1;\nvoid tail;\n`;
const HOSTILE_NAME = "web/a'&#b.ts";
const FILES = {
  'package.json': JSON.stringify({ name: 'kite-shop', type: 'module' }),
  'web/kite.ts': KITE,
  'web/size.ts': 'export const size = (n: number) => n;\r\nexport const big = 2;\r\n',
  'web/long.ts': Array.from({ length: LIMITS.lines + 5 }, (_, i) => `export const n${i + 1} = ${i + 1};`).join('\n') + '\n',
  'web/heavy.ts': Array.from({ length: 600 }, (_, i) => `// ${i} ${'é'.repeat(300)}`).join('\n') + '\n',
  'web/wide.ts': `export const wide = '${'x'.repeat(LIMITS.lineChars * 3)}';\n// ${'y'.repeat(LIMITS.lineChars - 4)}🪁\n`,
  'web/empty.ts': '',
  'web/bom.ts': '\uFEFFexport const bom = 1;\n',
  [HOSTILE_NAME]: `export const x = 1; // ${MARKUP}${RLO}\n`,
  'web/secret-sale.ts': 'export const sale = 1;\n',
  'web/gone.ts': 'export const gone = 1;\n',
  'web/edited.ts': 'export function first() {\n  return 1;\n}\n',
  'web/shrunk.ts': `${'// a line\n'.repeat(30)}export const last = 1;\n`,
  'web/swapped.ts': 'export const swapped = 1;\n',
  'web/twin.ts': 'export const twin = 1;\n',
  'web/hidden.ts': 'export const hidden = 1;\n',
  'web/binary.ts': 'export const binary = 1;\n',
  'web/huge.ts': 'export const huge = 1;\n',
  'server/main.js': 'export function serve() { return 1; }\n',
  'server/settings.json': '{ "port": 3000 }\n',
};
const LANES = [{ id: 'web', label: 'Web', kind: 'ui' }, { id: 'server', label: 'Server', kind: 'service' }];
const NODES = [
  { id: 'shop', label: 'Shop', kind: 'service', summary: 'The whole shop.' },
  { id: 'shop.pages', parent: 'shop', label: 'Pages', lane: 'web', summary: 'The pages.', paths: ['web/**'] },
  { id: 'shop.server', parent: 'shop', label: 'Server', lane: 'server', summary: 'Answers requests.', paths: ['server/**'] },
];
const ARCH = { project: { name: 'Kite shop', summary: 'A made-up shop.' }, include: ['code', 'config'], lanes: LANES, nodes: NODES };
const PLAIN = { project: ARCH.project, nodes: NODES.map(({ lane, ...n }) => ({ ...n, kind: n.kind || LANES.find((l) => l.id === lane).kind })) };

let shop, outsideDir, graph, server;
const servers = [];
/** Starts a project's own server; resolves to its address, its token and a way to ask for a file. */
async function serve(root) {
  const { child } = startScript(path.join(root, 'floorplan', 'serve.mjs'), ['--no-open', '--port', String(20000 + Math.floor(Math.random() * 20000)), '--claude', path.join(root, 'no-such-cli'), '--engine', 'claude']);
  servers.push(child);
  const base = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`server didn't start: ${out}`)), 20000);
    child.stdout.on('data', (d) => { out += d; const m = /Floorplan: (http:\/\/\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited (${code}): ${out}`)); });
  });
  const page = await (await fetch(base + '/')).text(), token = /"token":"([0-9a-f]+)"/.exec(page)[1];
  const raw = (address, headers = { 'x-floorplan-token': token }, options = {}) => fetch(base + address, { ...options, headers });
  const get = async (p, range = {}) => { const r = await raw(`/api/source?${new URLSearchParams({ path: p, ...range })}`); return { status: r.status, ...(await r.json()) }; };
  return { base, token, page, raw, get };
}
const stop = (child) => new Promise((resolve) => { if (child.exitCode !== null || child.signalCode) return resolve(); child.once('exit', resolve); child.kill(); });

before(async () => {
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-outside-'));
  fs.writeFileSync(path.join(outsideDir, 'private.ts'), 'private notes\n');
  shop = makeProject(FILES, { arch: ARCH });
  scanAndBuild(shop);
  run('build.mjs', shop, '--no-claude-md', '--artifact');
  graph = readGraph(shop);
  server = await serve(shop);
});
after(async () => { await Promise.all(servers.map(stop)); cleanup(shop); cleanup(outsideDir); });

// ---------- what a request gets ----------
test('a range of a file on the map: the lines as they are, and how many there are', async () => {
  assert.deepEqual(await server.get('web/kite.ts', { from: 4, to: 7 }), {
    status: 200, path: 'web/kite.ts', from: 4, to: 7, total: 9, lines: KITE.split('\n').slice(3, 7), cut: false, long: 0, changed: false,
  });
  const r = await server.raw('/api/source?path=web/kite.ts&from=4&to=4');
  assert.equal(r.headers.get('content-type'), 'application/json');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('without a range the whole file; line endings, a byte order mark and an empty file', async () => {
  const { from, to, total, lines } = await server.get('web/kite.ts');
  assert.deepEqual([from, to, total, lines.join('\n') + '\n'], [1, 9, 9, KITE]);
  assert.deepEqual((await server.get('web/size.ts')).lines, ['export const size = (n: number) => n;', 'export const big = 2;']);
  const bom = await server.get('web/bom.ts');
  assert.deepEqual([bom.lines, bom.changed], [['export const bom = 1;'], false]);
  const empty = await server.get('web/empty.ts');
  assert.deepEqual([empty.status, empty.total, empty.lines, empty.cut], [200, 0, [], false]);
});

test('from and to: left out, reversed, negative, huge, or not numbers', async () => {
  const lines = async (range) => { const r = await server.get('web/kite.ts', range); return r.error ? [r.status, r.error] : [r.from, r.to]; };
  assert.deepEqual(await lines({ from: 8 }), [8, 9]);
  assert.deepEqual(await lines({ to: 2 }), [1, 2]);
  assert.deepEqual(await lines({ from: 3, to: 999999999 }), [3, 9]);
  const past = await server.get('web/kite.ts', { from: 500, to: 510 });
  assert.deepEqual([past.status, past.from, past.to, past.total, past.lines, past.cut], [200, 500, 499, 9, [], false]);
  for (const bad of [{ from: 5, to: 4 }, { from: -1 }, { to: -1 }, { from: 0 }, { from: 1, to: 0 }, { from: '1e3' }, { from: 'one' }, { from: '' }, { to: '' }, { from: ' 1' }, { from: '1.5' }, { to: 'Infinity' }, { to: '9'.repeat(40) }]) {
    assert.deepEqual(await lines(bad), [400, 'bad_range'], JSON.stringify(bad));
  }
});

test('one reply holds so many lines, so many bytes and so much of one line, and says what it cut', async () => {
  const long = await server.get('web/long.ts');
  assert.deepEqual([long.lines.length, long.to, long.total, long.cut], [LIMITS.lines, LIMITS.lines, LIMITS.lines + 5, true]);
  assert.equal((await server.get('web/long.ts', { from: 1, to: LIMITS.lines })).cut, false, 'everything that was asked for');
  assert.deepEqual((({ from, to, cut }) => [from, to, cut])(await server.get('web/long.ts', { from: LIMITS.lines })), [LIMITS.lines, LIMITS.lines + 5, false]);
  const heavy = await server.get('web/heavy.ts');
  assert.ok(heavy.cut && heavy.lines.length < 600 && heavy.lines.length > 100);
  assert.ok(Buffer.byteLength(heavy.lines.join('\n')) <= LIMITS.bytes, 'counted in bytes, not characters');
  const wide = await server.get('web/wide.ts');
  assert.deepEqual([wide.long, wide.cut, wide.lines[0].length], [2, false, LIMITS.lineChars]);
  assert.ok(/y$/.test(wide.lines[1]), 'never half a character');
});

// ---------- what may be read ----------
test('only a path the map lists, letter for letter: no traversal, absolute path or other spelling', async () => {
  fs.writeFileSync(path.join(shop, 'notes.ts'), 'not mapped\n');
  const refused = async (query) => { const r = await server.raw(`/api/source?${query}`), text = await r.text(); assert.deepEqual([r.status, text], [404, '{"error":"not_on_map"}'], query); };
  for (const p of ['notes.ts', 'web', '', 'web/none.ts', '../outside.ts', 'web/../web/kite.ts', './web/kite.ts', 'web//kite.ts', 'WEB/kite.ts', 'web\\kite.ts', 'web/kite.ts\0', '/etc/hosts', path.join(shop, 'web/kite.ts'), 'floorplan/graph.json', 'floorplan/.cache/server.json', '__proto__']) {
    await refused(new URLSearchParams({ path: p }));
  }
  for (const q of ['', 'path=..%2f..%2fetc%2fhosts', 'path=web%2f%2e%2e%2fweb%2fkite.ts', 'path=web%252fkite.ts', 'path=%252e%252e%252fx', 'path=%E0%A4%A', 'path=nope&path=web/kite.ts']) await refused(q);
  // in the address itself, "..", also encoded, is only another address that doesn't exist
  for (const p of ['/api/source/../../web/kite.ts', '/api/source/%2e%2e/web/kite.ts', '/api/source/web/kite.ts']) assert.equal((await server.raw(p)).status, 404, p);
  assert.equal((await server.raw('/api/source?path=web/kite.ts', undefined, { method: 'POST' })).status, 404, 'only GET');
});

test('a link is followed only to another file the map lists', async (t) => {
  const link = (p, to) => { fs.rmSync(path.join(shop, p)); fs.symlinkSync(to, path.join(shop, p)); };
  const put = (p) => { fs.rmSync(path.join(shop, p)); fs.writeFileSync(path.join(shop, p), FILES[p]); };
  try { link('web/swapped.ts', path.join(outsideDir, 'private.ts')); } catch (e) { put('web/swapped.ts'); return t.skip(`no symlinks here: ${e.code}`); }
  try {
    assert.deepEqual(await server.get('web/swapped.ts'), { status: 403, error: 'outside' });
    // inside the project, but not a file the map lists: the running server's own token, and a settings file
    link('web/swapped.ts', path.join(shop, 'floorplan', '.cache', 'server.json'));
    assert.deepEqual(await server.get('web/swapped.ts'), { status: 403, error: 'outside' });
    fs.writeFileSync(path.join(shop, '.env'), 'PORT=3000\n');
    link('web/swapped.ts', '../.env');
    assert.deepEqual(await server.get('web/swapped.ts'), { status: 403, error: 'secret' });
    link('web/swapped.ts', 'kite.ts');
    const r = await server.get('web/swapped.ts');
    assert.deepEqual([r.status, r.path, r.lines[0], r.changed], [200, 'web/swapped.ts', "import { size } from './size';", true]);
    link('web/swapped.ts', 'swapped.ts');
    assert.deepEqual(await server.get('web/swapped.ts'), { status: 404, error: 'gone' }, 'a link to itself');
  } finally { put('web/swapped.ts'); fs.rmSync(path.join(shop, '.env'), { force: true }); }
  // a folder on the way that has become a link out of the project
  const kept = path.join(shop, 'server-kept');
  fs.renameSync(path.join(shop, 'server'), kept);
  try {
    fs.writeFileSync(path.join(outsideDir, 'main.js'), 'private notes\n');
    fs.symlinkSync(outsideDir, path.join(shop, 'server'), 'dir');
    assert.deepEqual(await server.get('server/main.js'), { status: 403, error: 'outside' });
  } finally { fs.rmSync(path.join(shop, 'server'), { force: true }); fs.renameSync(kept, path.join(shop, 'server')); }
});

test('a graph.json someone wrote a path into gets nothing outside the project either', async () => {
  const out = path.relative(shop, path.join(outsideDir, 'private.ts')).replace(/\\/g, '/');
  const g = { meta: graph.meta, files: [{ p: out }, { p: 'web' }, { p: 'web/../web/kite.ts' }] };
  const ask = (p) => readSource(shop, g, new URLSearchParams({ path: p }));
  assert.deepEqual(ask(out), { status: 403, body: { error: 'outside' } });
  assert.deepEqual(ask('web'), { status: 404, body: { error: 'gone' } });
  assert.deepEqual(ask('web/../web/kite.ts'), { status: 403, body: { error: 'outside' } });
});

test('a file named for secrets is on the map and is not shown; the worksheets use the same rule', async () => {
  assert.ok(graph.files.some((f) => f.p === 'web/secret-sale.ts'));
  assert.deepEqual(await server.get('web/secret-sale.ts'), { status: 403, error: 'secret' });
  const names = ['.env', 'a/.env.local', '.npmrc', 'a/server.pem', 'a/id_rsa', 'credentials.json', 'service-account.json', 'a/Secrets/x.ts'];
  assert.deepEqual(names.filter((n) => !NEVER_QUOTE.test(n)), []);
  const describe = fs.readFileSync(path.join(SKILL, 'scripts', 'describe.mjs'), 'utf8');
  assert.match(describe, /import \{ NEVER_QUOTE \} from '\.\.\/assets\/source\.mjs';/);
  assert.doesNotMatch(describe, /const NEVER_QUOTE/);
});

test('settings files, sign-ins and key files the worksheets’ rule doesn’t name are not sent either', async () => {
  const names = ['.envrc', 'prod.env', '.env-production', 'a/.dev.vars', '.yarnrc.yml', '.aws/credentials', '.git-credentials', '.htpasswd', 'terraform.tfstate', 'infra/terraform.tfstate.backup', 'config/database.yml',
    'appsettings.Production.json', 'appsettings.json', 'local.settings.json', 'docker-compose.yml', 'docker-compose.prod.yaml', 'compose.yaml', 'keys/gcp-key.json', 'keys/x-firebase-adminsdk-y.json', 'Prod.ENV', 'home/.ssh/config'];
  assert.deepEqual(names.filter((n) => !isPrivate(n)), []);
  // the names of Health's own list of credential files (scripts/lib/health.mjs)
  const health = fs.readFileSync(path.join(SKILL, 'scripts', 'lib', 'health.mjs'), 'utf8');
  assert.ok(health.includes(String.raw`/\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)$|service[-_]?account.*\.json$|^credentials?\.json$|firebase-adminsdk.*\.json$|^client_secret.*\.json$|-key\.json$/i`), 'Health looks for other names now: add them to NEVER_SENT in assets/source.mjs');
  assert.deepEqual(['a.pem', 'a.key', 'a.p12', 'a.pfx', 'a.jks', 'a.keystore', 'id_rsa', 'id_ed25519', 'my-service_account-2.json', 'credential.json', 'x-firebase-adminsdk.json', 'client_secret_1.json', 'gcp-key.json'].filter((n) => !isPrivate(`keys/${n}`)), []);
  // ordinary code and settings are
  assert.deepEqual(['src/env.ts', 'src/environment.ts', 'src/credentials.ts', 'src/database.ts', 'src/key.ts', 'src/compose.ts', 'src/application.ts', 'server/settings.json', 'package.json', 'tsconfig.json', 'src/keys.json', 'vars.ts'].filter(isPrivate), []);
  // and the server goes by it
  const g = { meta: graph.meta, files: names.map((p) => ({ p })) };
  for (const p of names) assert.deepEqual(readSource(shop, g, new URLSearchParams({ path: p })), { status: 403, body: { error: 'secret' } }, p);
});

test('a file in which Health found a password is not sent, by its own name or through a link', async (t) => {
  // made here, so nothing that looks like a key is in this repo
  const key = ['AKIA', 'Q7ZT5XN2VRB8KW4M'].join(''), root = makeProject({ 'package.json': '{}', 'web/pay.ts': `export const id = '${key}';\n`, 'web/ok.ts': 'export const ok = 1;\n', 'web/link.ts': 'export const link = 1;\n' }, { arch: { ...ARCH, nodes: NODES.slice(0, 2) } });
  try {
    scanAndBuild(root);
    const g = readGraph(root), ask = (p) => { const { status, body } = readSource(root, g, new URLSearchParams({ path: p })); return [status, body.error]; };
    assert.ok(g.health.issues.some((i) => i.kind === 'secret' && i.locations.some((l) => l.file === 'web/pay.ts')), 'Health finds it');
    assert.deepEqual([ask('web/pay.ts'), ask('web/ok.ts')], [[403, 'secret'], [200, undefined]]);
    fs.rmSync(path.join(root, 'web/link.ts'));
    try { fs.symlinkSync('pay.ts', path.join(root, 'web/link.ts')); } catch (e) { return t.skip(`no symlinks here: ${e.code}`); }
    assert.deepEqual(ask('web/link.ts'), [403, 'secret']);
  } finally { cleanup(root); }
});

/** Runs `swap` between the check of a path and the reading of the file, or with `early` in the middle of the check. */
function askWhile(swap, p, early = false) {
  const { openSync, readFileSync, lstatSync } = fs;
  let done = false;
  const first = (fn) => function (...args) { if (!done) { done = true; swap(); } return fn.apply(this, args); };
  if (early) fs.lstatSync = first(lstatSync); else { fs.openSync = first(openSync); fs.readFileSync = first(readFileSync); }
  try { return readSource(shop, graph, new URLSearchParams({ path: p })); } finally { Object.assign(fs, { openSync, readFileSync, lstatSync }); }
}

test('a file that becomes a link to somewhere else after it was checked is not followed', (t) => {
  const at = path.join(shop, 'web/twin.ts'), folder = path.join(shop, 'web'), kept = path.join(shop, 'web-kept');
  try { fs.symlinkSync('x', path.join(outsideDir, 'try')); } catch (e) { return t.skip(`no symlinks here: ${e.code}`); }
  const gone = { status: 404, body: { error: 'gone' } };
  try {
    assert.deepEqual(askWhile(() => { fs.rmSync(at); fs.symlinkSync(path.join(outsideDir, 'private.ts'), at); }, 'web/twin.ts'), gone);
    // another file in its place
    fs.rmSync(at); fs.writeFileSync(at, FILES['web/twin.ts']);
    assert.deepEqual(askWhile(() => { fs.writeFileSync(`${at}.new`, 'export const other = 1;\n'); fs.renameSync(`${at}.new`, at); }, 'web/twin.ts'), gone);
    // the folder it is in becomes the link, so the last part of the path is a real file
    fs.writeFileSync(path.join(outsideDir, 'twin.ts'), 'private notes\n');
    for (const early of [false, true]) {
      assert.deepEqual(askWhile(() => { fs.renameSync(folder, kept); fs.symlinkSync(outsideDir, folder, 'dir'); }, 'web/twin.ts', early), gone, `early: ${early}`);
      fs.rmSync(folder); fs.renameSync(kept, folder);
    }
  } finally {
    if (fs.existsSync(kept)) { fs.rmSync(folder, { force: true }); fs.renameSync(kept, folder); }
    fs.rmSync(at, { force: true }); fs.writeFileSync(at, FILES['web/twin.ts']);
  }
  assert.equal(readSource(shop, graph, new URLSearchParams({ path: 'web/twin.ts' })).status, 200);
});

test('a pipe at the path is no file, and does not hold up the server', { skip: process.platform === 'win32' && 'no named pipes in folders' }, () => {
  // in a process of its own, which can be stopped if it waits for a writer that never comes
  const root = makeProject({ 'a.ts': 'export const a = 1;\n' });
  const code = `import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { readSource } from ${JSON.stringify(new URL('../skills/floorplan/assets/source.mjs', import.meta.url).href)};
    const root = ${JSON.stringify(root)}, at = path.join(root, 'a.ts'), { openSync, readFileSync } = fs;
    const swap = () => { fs.openSync = openSync; fs.readFileSync = readFileSync; fs.rmSync(at); execFileSync('mkfifo', [at]); };
    fs.openSync = (...a) => { swap(); return openSync(...a); }; fs.readFileSync = (...a) => { swap(); return readFileSync(...a); };
    const ask = () => readSource(root, { meta: { model: {} }, files: [{ p: 'a.ts' }] }, new URLSearchParams({ path: 'a.ts' }));
    console.log(JSON.stringify([ask(), ask()]));`;
  try {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' });
    assert.equal(r.signal, null, 'it waited');
    const gone = { status: 404, body: { error: 'gone' } };
    assert.deepEqual(JSON.parse(r.stdout), [gone, gone], r.stderr);
  } finally { cleanup(root); }
});

test('a file that is binary, too big, or not there any more', async () => {
  const at = (p) => path.join(shop, p);
  try {
    fs.writeFileSync(at('web/binary.ts'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    assert.deepEqual(await server.get('web/binary.ts'), { status: 415, error: 'binary' });
    fs.writeFileSync(at('web/huge.ts'), 'x\n'.repeat(LIMITS.fileBytes / 2 + 1));
    assert.deepEqual(await server.get('web/huge.ts'), { status: 413, error: 'too_big' });
    fs.rmSync(at('web/gone.ts'));
    assert.deepEqual(await server.get('web/gone.ts'), { status: 404, error: 'gone' });
    fs.mkdirSync(at('web/gone.ts'));
    assert.deepEqual(await server.get('web/gone.ts'), { status: 404, error: 'gone' }, 'a folder now');
  } finally {
    fs.rmSync(at('web/gone.ts'), { recursive: true, force: true });
    for (const p of ['web/binary.ts', 'web/huge.ts', 'web/gone.ts']) fs.writeFileSync(at(p), FILES[p]);
  }
});

test('a file changed after the build says so, by its content, or by its time when the map has no hash of it', async () => {
  fs.writeFileSync(path.join(shop, 'web/edited.ts'), `// new\n${FILES['web/edited.ts']}`);
  const r = await server.get('web/edited.ts', { from: 1, to: 3 });
  assert.deepEqual([r.changed, r.lines[0]], [true, '// new']);
  // saved again with the same text: not a change
  const now = new Date(Date.now() + 60000);
  fs.writeFileSync(path.join(shop, 'web/edited.ts'), FILES['web/edited.ts']);
  fs.utimesSync(path.join(shop, 'web/edited.ts'), now, now);
  assert.equal((await server.get('web/edited.ts')).changed, false);
  // the lines a leaf had are gone
  fs.writeFileSync(path.join(shop, 'web/shrunk.ts'), 'export const last = 1;\n');
  const shrunk = await server.get('web/shrunk.ts', { from: 31, to: 31 });
  assert.deepEqual([shrunk.changed, shrunk.lines, shrunk.total], [true, [], 1]);
  fs.writeFileSync(path.join(shop, 'web/shrunk.ts'), FILES['web/shrunk.ts']);
  // a settings file has no hash
  const settings = path.join(shop, 'server/settings.json');
  assert.ok(!('h' in graph.files.find((f) => f.p === 'server/settings.json')));
  assert.equal((await server.get('server/settings.json')).changed, false);
  fs.utimesSync(settings, now, now);
  assert.equal((await server.get('server/settings.json')).changed, true);
});

// ---------- who may ask ----------
test('no token, a wrong one, one in the address, another website or another host name: refused, with nothing said', async () => {
  const address = '/api/source?path=web/kite.ts', good = { 'x-floorplan-token': server.token };
  const refused = async (r) => { assert.equal(r.status, 403); assert.equal(await r.text(), ''); };
  await refused(await server.raw(address, {}));
  await refused(await server.raw(address, { 'x-floorplan-token': 'wrong' }));
  await refused(await server.raw(address, { 'x-floorplan-token': server.token.toUpperCase() + 'x' }));
  await refused(await server.raw(`${address}&token=${server.token}`, {}));
  for (const origin of ['https://evil.example', 'null', server.base.replace('127.0.0.1', 'localhost'), server.base.replace('http:', 'https:')]) await refused(await server.raw(address, { ...good, origin }));
  assert.equal((await server.raw(address, { ...good, origin: server.base })).status, 200);
  // no permission for other websites, asked for or not
  const preflight = await server.raw(address, { origin: 'https://evil.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-floorplan-token' }, { method: 'OPTIONS' });
  assert.equal(preflight.status, 403);
  assert.equal((await server.raw(address)).headers.get('access-control-allow-origin'), null);
  const { hostname, port } = new URL(server.base);
  const asHost = (host) => new Promise((resolve, reject) => http.get({ hostname, port, path: address, headers: { ...good, host } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject));
  assert.deepEqual(await Promise.all([`evil.example:${port}`, `192.168.1.20:${port}`, `127.0.0.1:${port}`].map(asHost)), [403, 403, 200]);
});

// ---------- copies ----------
test('no copy of the map holds source text, and an exported one can’t ask for any', async () => {
  const dir = path.join(shop, 'floorplan');
  const exported = await (await server.raw('/api/export', { 'x-floorplan-token': server.token, 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ include: ['flows', 'notes', 'recent', 'health'] }) })).text();
  const copies = { exported, page: server.page, ...Object.fromEntries(['index.html', 'graph.json', 'artifact.html', 'query.mjs'].map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')])) };
  for (const [name, text] of Object.entries(copies)) { assert.ok(text.length > 1000 && text.includes('web/kite.ts') === (name !== 'query.mjs'), name); assert.ok(!text.includes(INSIDE), name); }
  // the exported copy: no server, no folder for editor links, and a policy that lets it contact nothing
  assert.match(exported, /<meta http-equiv="Content-Security-Policy" data-floorplan-policy="export" content="[^"]*connect-src 'none'/);
  assert.match(policyFor(exported, 'export'), /connect-src 'none'/);
  assert.match(server.page, /window\.FLOORPLAN_SERVER=/);
  for (const n of ['exported', 'artifact.html', 'index.html']) assert.doesNotMatch(copies[n], /window\.FLOORPLAN_SERVER=/, n);
  for (const n of ['exported', 'page', 'artifact.html', 'index.html']) assert.equal(copies[n].split('/* ui/27-code.js */').length, 2, n);
  const dataOf = (html) => { const b = scriptBlocks(html).find((x) => x.body.startsWith('window.FLOORPLAN = ')); return JSON.parse(b.body.slice('window.FLOORPLAN = '.length, -1)); };
  for (const n of ['exported', 'artifact.html']) { const g = dataOf(copies[n]); assert.equal(g.meta.root, null, n); assert.deepEqual(panelOf({ html: copies[n], graph: g }).sections('f:web/kite.ts'), [], n); }
  assert.ok(fs.readFileSync(path.join(dir, 'source.mjs')).equals(fs.readFileSync(path.join(SKILL, 'assets', 'source.mjs'))), 'the build puts it next to the server');
});

// ---------- the side panel ----------
/**
 * The page's Code section, run in Node: ui/27-code.js as the built page carries it, with the page's own escaping and
 * editor links, and a stand-in for the rest of the browser. `reply(url, options)` stands in for the server.
 */
function panelOf({ html = fs.readFileSync(path.join(shop, 'floorplan', 'index.html'), 'utf8'), graph: g = graph, reply = null }) {
  const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `the page has "${from}"`); return html.slice(a, b); };
  const code = scriptBlocks(html).map((b) => b.body).find((s) => s.startsWith('/* ui/27-code.js */'));
  const window = reply ? { FLOORPLAN_SERVER: { token: 'the-token', editor: null } } : {};
  const helpers = new Function('G', 'window', 'PLAN', `${cut('const h = (s) =>', '// ---------- when the browser says no')}\n${cut('const EDITOR_SCHEMES = ', '// ---------- end: editor links')}\nreturn { h, hk, editorUrl };`)(g, window, !!g.meta.blueprint);
  const added = [], asked = [], sheets = [];
  const file = (p) => g.files.find((f) => f.p === p);
  window.Floorplan = {
    ...helpers, graph: g, exported: g.meta.exported || null, iconI: () => '', plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`,
    addPanelSection: (where, fn) => { assert.equal(where, 'item'); added.push(fn); },
    info(id) {
      if (id.startsWith('f:')) return { type: 'file', f: file(id.slice(2)) };
      const m = /^s:(.*)#(\d+)$/.exec(id);
      return m ? { type: 'symbol', f: file(m[1]), s: file(m[1]).s[+m[2]] } : { type: 'node' };
    },
  };
  vm.runInNewContext(code, {
    window, URLSearchParams, console, document: { createElement: () => ({}), head: { appendChild: (s) => sheets.push(s.textContent) } },
    fetch: async (url, options) => { asked.push([url, options]); if (!reply) throw new Error('no request may be made'); return reply(url, options); },
  });
  const sections = (id) => added.map((fn) => fn(id)).filter(Boolean);
  /** What the section holds once the reply is in. */
  async function shown(id, isConnected = true) {
    const [s] = sections(id), box = { innerHTML: '', isConnected };
    await s.bind({ querySelector: (q) => { assert.equal(q, '[data-code]'); return box; } });
    return { first: s.html, html: box.innerHTML };
  }
  return { sections, shown, asked, css: sheets.join('') };
}
const answer = (body, status = 200) => () => new Response(body === null ? null : JSON.stringify(body), { status });
const fromServer = (url, options) => server.raw(url, options.headers['x-floorplan-token'] === 'the-token' ? undefined : {});
const idOf = (p, name) => `s:${p}#${graph.files.find((f) => f.p === p).s.findIndex((s) => s[0] === name)}`;
/** The code a section shows, as a person would copy it: the numbers are in attributes, which nobody copies. */
const copied = (html) => /<pre[^>]*>([\s\S]*)<\/pre>/.exec(html)[1].replace(/<[^>]*>/g, '').replace(/&(lt|gt|quot|#39|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[e]);

test('a declaration shows its own lines, and a file all of them, with numbers that are not part of the text', async () => {
  const panel = panelOf({ reply: fromServer });
  const leaf = await panel.shown(idOf('web/kite.ts', 'fly'));
  assert.match(leaf.first, /<h3>Code<\/h3><div data-code><p class="cv-s">Reading the file…<\/p><\/div>/);
  assert.equal(panel.asked[0][0], '/api/source?path=web%2Fkite.ts&from=4&to=7');
  assert.deepEqual({ ...panel.asked[0][1].headers }, { 'x-floorplan-token': 'the-token' });
  assert.equal(copied(leaf.html), KITE.split('\n').slice(3, 7).join('\n') + '\n');
  assert.deepEqual([...leaf.html.matchAll(/data-n="(\d+)"/g)].map((m) => m[1]), ['4', '5', '6', '7']);
  assert.match(leaf.html, /Lines 4–7 of 9\./);
  assert.doesNotMatch(leaf.html, /callout/);
  assert.equal(copied((await panel.shown('f:web/kite.ts')).html), KITE);
  assert.equal(panel.asked.at(-1)[0], '/api/source?path=web%2Fkite.ts&from=1');
  assert.match((await panel.shown('f:web/empty.ts')).html, /This file is empty/);
  assert.match(panel.css, /::before \{ content: attr\(data-n\);[^}]*user-select: none/);
  assert.doesNotMatch(panel.css, /#[0-9a-f]{3,8}\b|rgba?\(\d/i, 'colours come from the page');
  assert.deepEqual(panel.sections('n:shop'), [], 'a part of the map has no code of its own');
});

test('a redraw of the same panel keeps what it shows; a reply for a panel that is gone is dropped', async () => {
  const panel = panelOf({ reply: fromServer }), id = idOf('web/kite.ts', 'fly');
  assert.equal((await panel.shown(id, false)).html, '');
  assert.match(panel.sections(id)[0].html, /Reading the file/);
  const { html } = await panel.shown(id);
  assert.ok(panel.sections(id)[0].html.includes(html));
  assert.match(panel.sections('f:web/kite.ts')[0].html, /Reading the file/);
});

test('an export whose end the map doesn’t know shows the lines after its start, and says so', async () => {
  const id = idOf('server/main.js', 'serve'), panel = panelOf({ reply: fromServer });
  assert.equal(graph.files.find((f) => f.p === 'server/main.js').s[0].length, 5);
  assert.match((await panel.shown(id)).html, /Line 1 of 1\. The map doesn’t know where this part ends\./);
  assert.equal(panel.asked[0][0], '/api/source?path=server%2Fmain.js&from=1&to=40');
});

test('what was cut, a file that changed and every refusal are said in words', async () => {
  const say = async (body, status) => (await panelOf({ reply: answer(body, status) }).shown('f:web/kite.ts')).html;
  const ok = { path: 'web/kite.ts', from: 1, to: 1, total: 1, lines: ['a'], cut: false, long: 0, changed: false };
  assert.match(await say({ ...ok, cut: true, total: 9000 }), /Line 1 of 9000\. The rest is too long to show here/);
  assert.match(await say({ ...ok, long: 2 }), /2 long lines cut short/);
  const changed = await say({ ...ok, changed: true });
  assert.match(changed, /class="callout">This file has changed since the map was built/);
  assert.equal(copied(changed), 'a\n', 'and the code is still there');
  assert.match(await say({ ...ok, from: 31, to: 30, lines: [], changed: true }), /has changed since[\s\S]*now ends at line 1, before this part/);
  const words = {};
  for (const [status, error] of [[403, 'secret'], [403, 'outside'], [404, 'not_on_map'], [404, 'gone'], [413, 'too_big'], [415, 'binary'], [400, 'bad_range']]) words[error] = await say({ error }, status);
  words.token = await say(null, 403);
  assert.match(words.token, /restarted since this page opened/);
  assert.match(words.secret, /settings file or a file for secrets/);
  assert.equal(new Set(Object.values(words)).size, 8);
  const offline = await panelOf({ reply: () => { throw new TypeError('Failed to fetch'); } }).shown('f:web/kite.ts');
  assert.match(offline.html, /Couldn’t reach the map’s server/);
});

test('markup, a reordering character and a hostile file name stay text', async () => {
  const id = `f:${HOSTILE_NAME}`, panel = panelOf({ reply: fromServer }), { first, html } = await panel.shown(id);
  assert.equal(new URL(panel.asked[0][0], 'http://x').searchParams.get('path'), HOSTILE_NAME);
  for (const text of [first, html]) assert.ok(!/<(img|script)/i.test(text) && !text.includes(RLO) && !text.includes(HOSTILE_NAME), text);
  assert.equal(html.match(/<\/pre>/g).length, 1);
  assert.equal(copied(html), `export const x = 1; // ${MARKUP}[U+202E]\n`);
  assert.match(html, /aria-label="Code of web\/a&#39;&amp;#b\.ts"/);
});

test('a file has its code at the end of the panel, in a low box that lets go of the wheel, and a declaration at the top', () => {
  const panel = panelOf({ reply: fromServer }), [file] = panel.sections('f:web/kite.ts'), [leaf] = panel.sections(idOf('web/kite.ts', 'fly'));
  assert.deepEqual([!!file.top, leaf.top], [false, true]);
  assert.ok(file.html.includes('cv-file') && !leaf.html.includes('cv-file'));
  assert.match(panel.css, /\.cv-file \.cv-box \{ max-height: [^}]*240px/);
  assert.doesNotMatch(panel.css, /overscroll-behavior/);
  assert.match(panel.css, /\.cv-box pre \{[^}]*font-variant-ligatures: none/);
});

test('the byte order mark a file starts with is not shown, and every other invisible character is', async () => {
  const panel = panelOf({ reply: fromServer });
  assert.equal(copied((await panel.shown('f:web/bom.ts')).html), 'export const bom = 1;\n');
  assert.equal(copied((await panel.shown(idOf('web/bom.ts', 'bom'))).html), 'export const bom = 1;\n');
  const reply = (from) => answer({ path: 'web/kite.ts', from, to: from + 1, total: 9, lines: ['\uFEFFa\uFEFF', '\uFEFFb'], cut: false, long: 0, changed: false });
  assert.equal(copied((await panelOf({ reply: reply(1) }).shown('f:web/kite.ts')).html), 'a[U+FEFF]\n[U+FEFF]b\n');
  assert.equal(copied((await panelOf({ reply: reply(2) }).shown('f:web/kite.ts')).html), '[U+FEFF]a[U+FEFF]\n[U+FEFF]b\n');
});

test('without the server: a sentence and no request; no lanes or a blueprint: no section at all', () => {
  const panel = panelOf({}), [s] = panel.sections(idOf('web/kite.ts', 'fly'));
  assert.match(s.html, /<h3>Code<\/h3><p class="cv-s">To read the code here, ask/);
  assert.doesNotMatch(s.html, /<a |Open in editor/, 'the panel has that link already');
  assert.ok(!s.bind);
  assert.deepEqual(panel.asked, []);
  // an exported copy never asks, even inside a page that has a server of its own
  const exported = panelOf({ graph: { ...graph, meta: { ...graph.meta, root: null, exported: { include: [] } } }, reply: fromServer });
  assert.deepEqual([exported.sections('f:web/kite.ts'), exported.asked], [[], []]);
  const { model, ...meta } = graph.meta;
  for (const m of [meta, { ...graph.meta, blueprint: {} }]) assert.deepEqual(panelOf({ graph: { ...graph, meta: m }, reply: fromServer }).sections('f:web/kite.ts'), []);
});

test('a map without lanes: its server hands out no code', async () => {
  const plain = makeProject(FILES, { arch: PLAIN });
  try {
    scanAndBuild(plain);
    const s = await serve(plain);
    assert.deepEqual(await s.get('web/kite.ts'), { status: 404, error: 'no_code' });
    assert.equal((await s.raw('/api/source?path=web/kite.ts', {})).status, 403);
    await stop(servers.at(-1));
  } finally { cleanup(plain); }
});
