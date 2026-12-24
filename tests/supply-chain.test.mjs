// A tripwire for what the plugin can do on someone's computer. docs/is-it-safe.md promises: no hooks, no
// MCP servers, no dependencies or install steps, nothing downloaded or run from the internet, one outbound
// network call (the opt-in waitlist), a fixed list of programs it runs, and vendored files that match their
// published versions. These tests fail if any of that changes, so a change like that can't slip in unnoticed,
// in a pull request or anywhere else. If a change is intended, update this file and docs/is-it-safe.md together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO, SKILL } from './helpers.mjs';

/** Relative paths of every file under dir, with forward slashes, leaving out git's own folder and installs. */
const allFiles = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).replace(/\\/g, '/'))
  .filter((f) => !/^(\.git|node_modules)\//.test(f));
const UPDATE = 'If this is intended, update tests/supply-chain.test.mjs and docs/is-it-safe.md together.';
const rel = (f) => path.relative(SKILL, f).replace(/\\/g, '/');
const read = (f) => fs.readFileSync(f, 'utf8');
const json = (p) => JSON.parse(read(path.join(REPO, p)));
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const shipped = allFiles(SKILL).map((f) => path.join(SKILL, f));
const isVendor = (f) => rel(f).startsWith('assets/vendor/');
// the code that runs: scripts, the map's server, the page and its add-ons (not the vendored layout engine)
const code = shipped.filter((f) => /\.(mjs|js|html)$/.test(f) && !isVendor(f));
/** Every match of `re` in the shipped code, as { file, text, line }, skipping comment lines. */
function find(re) {
  const out = [];
  for (const f of code) {
    read(f).split('\n').forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
      for (const m of line.matchAll(new RegExp(re, 'g'))) out.push({ file: rel(f), text: m[0], line: i + 1, m });
    });
  }
  return out;
}

/** fp2: the same over whole files, so a call may go over several lines. Whole-line comments are left out first. */
function findAcross(re) {
  return code.flatMap((f) => {
    const text = read(f).split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
    return [...text.matchAll(new RegExp(re, 'g'))].map((m) => ({ file: rel(f), text: m[0], m }));
  });
}

test('the plugin is only a skill: no hooks, MCP servers or commands that run on their own', () => {
  // .claude/ is the maintainer's own local settings, ignored by git
  const all = allFiles(REPO).filter((f) => !f.startsWith('.claude/'));
  assert.deepEqual(all.filter((f) => /(^|\/)(hooks\.json|\.mcp\.json|\.lsp\.json)$/.test(f) || /(^|\/)hooks\//.test(f)), [], `no hooks or MCP/LSP servers. ${UPDATE}`);
  // documentationUrl, privacyPolicyUrl and supportUrl are only links, shown on the Claude plugin directory listing
  assert.deepEqual(Object.keys(json('.claude-plugin/plugin.json')).sort(), ['author', 'description', 'documentationUrl', 'homepage', 'keywords', 'license', 'name', 'privacyPolicyUrl', 'repository', 'supportUrl', 'version'], `Claude Code manifest: nothing beyond the skill. ${UPDATE}`);
  assert.deepEqual(Object.keys(json('.codex-plugin/plugin.json')).sort(), ['author', 'description', 'homepage', 'interface', 'keywords', 'license', 'name', 'repository', 'requires_local_executor', 'skills', 'version'], `Codex manifest: nothing beyond the skill. ${UPDATE}`);
  assert.equal(json('.codex-plugin/plugin.json').skills, './skills/');
  // both marketplaces install from this repo itself, never from somewhere else
  assert.deepEqual(json('.claude-plugin/marketplace.json').plugins.map((p) => p.source), ['./']);
  for (const p of json('.agents/plugins/marketplace.json').plugins) assert.equal(typeof p.source === 'string' ? p.source : p.source?.path, './', `Codex marketplace source. ${UPDATE}`);
});

test('nothing to install: no dependencies and no install scripts', () => {
  const pkg = json('package.json');
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies']) assert.equal(pkg[k], undefined, `package.json ${k}. ${UPDATE}`);
  assert.deepEqual(pkg.scripts, { test: 'node --test' }, `package.json scripts: only the tests. ${UPDATE}`);
  assert.ok(!allFiles(REPO).some((f) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(f)), 'no lockfile, because nothing is installed');
});

test('the only commands pre-approved are the skill’s own scripts, and that list is fixed', () => {
  const front = /^---\n([\s\S]*?)\n---/.exec(read(path.join(SKILL, 'SKILL.md')).replace(/\r\n/g, '\n'))[1];
  // each script runs without a prompt while the skill is in use, so adding one is a deliberate change
  const SCRIPTS = ['build.mjs', 'calls.mjs', 'delta.mjs', 'describe.mjs', 'open.mjs', 'plan.mjs', 'recent.mjs', 'refresh.mjs', 'scan.mjs', 'status.mjs'];
  const granted = /^allowed-tools:\n((?: {2}- .*\n?)+)/m.exec(front + '\n')?.[1].trim().split('\n').map((l) => l.replace(/^\s*- /, '').trim());
  assert.deepEqual(granted, SCRIPTS.map((s) => `Bash(node \${CLAUDE_SKILL_DIR}/scripts/${s} *)`), `SKILL.md allowed-tools: exactly the skill's own scripts. ${UPDATE}`);
  const scripts = fs.readdirSync(path.join(SKILL, 'scripts')).filter((n) => !fs.statSync(path.join(SKILL, 'scripts', n)).isDirectory()).sort();
  assert.deepEqual(scripts, SCRIPTS, `scripts/ list. ${UPDATE}`);
});

test('it reaches the internet in one place: the waitlist, only when someone signs up', () => {
  // no network modules except the map's own local server
  const netImports = find(/from\s+['"](?:node:)?(https?|http2|net|tls|dgram|dns|undici)['"]|require\(\s*['"](?:node:)?(https?|http2|net|tls|dgram|dns|undici)['"]\s*\)/);
  assert.deepEqual(netImports.map((x) => `${x.file}: ${x.text}`), [`assets/serve.mjs: from 'node:http'`], `network modules. ${UPDATE}`);
  // the server listens on this machine only
  assert.match(read(path.join(SKILL, 'assets', 'serve.mjs')), /server\.listen\(port, '127\.0\.0\.1'\);/);
  assert.doesNotMatch(read(path.join(SKILL, 'assets', 'serve.mjs')), /\.listen\([^)]*(0\.0\.0\.0|::)/);

  // every request: to the map's own server, except the one waitlist call
  const LOCAL = /^(['"`]\/|s\.url \+)/;
  const calls = find(/\bfetch\(\s*([^,)]+)/).map((x) => ({ ...x, arg: x.m[1].trim() }));
  const outside = calls.filter((c) => !LOCAL.test(c.arg));
  assert.deepEqual(outside.map((c) => `${c.file}: fetch(${c.arg}`), ['assets/serve.mjs: fetch(WAITLIST_URL'], `requests that leave this computer. ${UPDATE}`);
  assert.match(read(path.join(SKILL, 'assets', 'serve.mjs')), /const WAITLIST_URL = process\.env\.FLOORPLAN_WAITLIST_URL \|\| 'https:\/\/floorplan-waitlist-690500262396\.us-central1\.run\.app\/';/);
  assert.deepEqual(find(/\b(WebSocket|XMLHttpRequest|sendBeacon|importScripts)\b/).map((x) => `${x.file}: ${x.text}`), [], `other ways to reach a server. ${UPDATE}`);
  assert.deepEqual(find(/new EventSource\(\s*(?!['"`]\/)/).map((x) => `${x.file}:${x.line}`), [], 'live reload only from the local server');

  // the map page loads nothing from the internet: layout engine and fonts are built in
  const page = read(path.join(SKILL, 'assets', 'viewer.html'));
  assert.doesNotMatch(page, /<script[^>]*\ssrc=/i, 'no external scripts');
  assert.doesNotMatch(page, /<link[^>]*href=["']https?:/i, 'no external stylesheets or fonts');
  assert.doesNotMatch(page, /url\(\s*["']?https?:/i, 'no external images or fonts in CSS');
});

test('it runs a fixed list of programs, and never through a shell', () => {
  const importers = find(/from\s+['"](?:node:)?child_process['"]/).map((x) => x.file).sort();
  assert.deepEqual(importers, ['assets/serve.mjs', 'scripts/lib/common.mjs', 'scripts/lib/program.mjs', 'scripts/open.mjs', 'scripts/refresh.mjs'], `files that start programs. ${UPDATE}`); // fp2: program.mjs
  // only spawn and execFileSync, which take a program and its arguments (regex .exec() is text matching)
  const names = find(/import\s*\{([^}]*)\}\s*from\s+['"](?:node:)?child_process['"]/).flatMap((x) => x.m[1].split(',').map((n) => n.trim()));
  assert.deepEqual([...new Set(names)].sort(), ['execFileSync', 'spawn'], `child_process functions used. ${UPDATE}`);
  assert.deepEqual(find(/(?<![.\w])(exec|execSync|fork|spawnSync|execFile)\(/).map((x) => `${x.file}:${x.line} ${x.text}`), [], `other ways to start programs. ${UPDATE}`);
  assert.deepEqual(find(/shell:\s*true/).map((x) => `${x.file}:${x.line}`), [], 'never through a shell');
  // what each call starts: where/which, the Claude Code or Codex CLI, Node running the skill's own scripts,
  // git, and the system's "open this address in the browser" command
  const ALLOWED = new Set([
    "process.platform === 'win32' ? 'where' : 'which'",
    'cli.cmd',
    'process.execPath',
    'node',
    "'git'",
    'opener[0]',
    'cmd',
    'program', // fp2 4.4: startProgram in lib/program.mjs, whose callers are pinned below
  ]);
  const starts = find(/\b(spawn|execFileSync)\(\s*([^,]+),/).map((x) => ({ ...x, prog: x.m[2].trim() }));
  assert.ok(starts.length >= 8, 'found the calls');
  assert.deepEqual(starts.filter((s) => !ALLOWED.has(s.prog)).map((s) => `${s.file}:${s.line} ${s.prog}`), [], `programs started. ${UPDATE}`);
  assert.match(read(path.join(SKILL, 'scripts', 'refresh.mjs')), /const node = process\.execPath;/);
  // fp2 4.4: one file starts a program it is given, startProgram. It is used for Node on the skill's own scripts, and
  // by calls.mjs for an indexer that is already installed (lib/indexer.mjs finds it)
  assert.deepEqual(starts.filter((s) => s.prog === 'program').map((s) => s.file), ['scripts/lib/program.mjs'], `files that start a program they are given. ${UPDATE}`);
  assert.deepEqual(findAcross(/\b(?:spawn|execFileSync)\(\s*program\b/).map((x) => x.file), ['scripts/lib/program.mjs'], UPDATE);
  assert.deepEqual([...new Set(findAcross(/\bstartProgram\b/).map((x) => x.file))].sort(), ['scripts/calls.mjs', 'scripts/lib/program.mjs'], `files that name startProgram. ${UPDATE}`);
  const passed = findAcross(/(?<!function )\bstartProgram\(\s*([^,]+),/).map((x) => `${x.file}: ${x.m[1].trim()}`);
  assert.deepEqual(passed, ['scripts/calls.mjs: indexer.program', 'scripts/lib/program.mjs: process.execPath'], `programs started through startProgram. ${UPDATE}`);
  assert.match(read(path.join(SKILL, 'scripts', 'calls.mjs')), /const INDEXER = 'scip-typescript';/);
  // the browser openers open the map's local address and nothing else
  const openers = /\? \['cmd', \['\/c', 'start', '', u\]\] : process\.platform === 'darwin' \? \['open', \[u\]\] : \['xdg-open', \[u\]\]/;
  assert.match(read(path.join(SKILL, 'assets', 'serve.mjs')), openers);
  assert.match(read(path.join(SKILL, 'scripts', 'open.mjs')), openers);
});

test('no code is downloaded, decoded or built from text at run time', () => {
  assert.deepEqual(find(/(?<![.\w])eval\(/).map((x) => `${x.file}:${x.line}`), [], `eval. ${UPDATE}`);
  // the one exception: serve.mjs loads the map's own lookup code from floorplan/query.mjs, a file the build wrote
  assert.deepEqual(find(/new Function\(/).map((x) => x.file), ['assets/serve.mjs'], `new Function. ${UPDATE}`);
  assert.match(read(path.join(SKILL, 'assets', 'serve.mjs')), /const coreSrc = fs\.readFileSync\(path\.join\(here, 'query\.mjs'\), 'utf8'\)/);
  assert.deepEqual(find(/\bimport\s*\(/).map((x) => `${x.file}:${x.line}`), [], `dynamic import. ${UPDATE}`);
  assert.deepEqual(find(/from\s+['"](?:node:)?(vm|worker_threads|inspector|wasi)['"]|new Worker\(|WebAssembly\./).map((x) => `${x.file}: ${x.text}`), [], `other ways to run code. ${UPDATE}`);
  // fp2 4.0: compiled code is loaded at run time by one file, and only the vendored parser and its grammars
  const loads = findAcross(/\b(Language\s*\.\s*load|Parser\s*\.\s*init)\(\s*([^\n]*)/);
  assert.deepEqual(loads.map((x) => `${x.file}: ${x.m[1]}`).sort(), ['scripts/lib/leaves.mjs: Language.load', 'scripts/lib/leaves.mjs: Parser.init'], `who loads the parser. ${UPDATE}`);
  assert.match(loads.find((x) => x.m[1] === 'Language.load').m[2], /^path\.join\(VENDOR, `tree-sitter-\$\{\w+\}\.wasm`\)/, `what it loads. ${UPDATE}`);
  assert.match(read(path.join(SKILL, 'scripts', 'lib', 'leaves.mjs')), /^const VENDOR = path\.join\(path\.dirname\(fileURLToPath\(import\.meta\.url\)\), '\.\.', '\.\.', 'assets', 'vendor', 'tree-sitter'\);$/m);
  assert.deepEqual(findAcross(/['"`][^'"`\n]*tree-sitter[^'"`\n]*\.mjs['"`]/).map((x) => x.file), ['scripts/lib/leaves.mjs'], `who imports the parser. ${UPDATE}`);
  // decoding base64: only Health reading the middle of a token it found, to tell what kind of token it is
  assert.deepEqual(find(/\batob\(|['"]base64['"]\s*\)/).filter((x) => x.file !== 'scripts/build.mjs').map((x) => x.file), ['scripts/lib/health.mjs'], `base64 decoding. ${UPDATE}`);
  // no long opaque strings that could hide a payload (the build inlines the logo and fonts from files)
  assert.deepEqual(find(/[A-Za-z0-9+/=]{160,}/).map((x) => `${x.file}:${x.line}`), [], 'long encoded strings');
});

test('every shipped file is source, text or a known kind of image or font', () => {
  const kinds = new Set(shipped.map((f) => path.extname(f).toLowerCase()));
  assert.deepEqual([...kinds].sort(), ['.html', '.js', '.json', '.md', '.mjs', '.png', '.txt', '.wasm', '.woff2', '.yaml'].filter((k) => kinds.has(k)), 'kinds of file'); // fp2: .wasm
  for (const k of kinds) assert.ok(['.html', '.js', '.json', '.md', '.mjs', '.png', '.txt', '.wasm', '.woff2', '.yaml'].includes(k), `unexpected kind of file: ${k}. ${UPDATE}`); // fp2: .wasm
  // fp2 4.0: .wasm is compiled code, so it is allowed only for the parser, whose files are pinned below
  assert.deepEqual(shipped.map(rel).filter((f) => f.endsWith('.wasm') && !f.startsWith('assets/vendor/tree-sitter/')), [], `compiled code outside the vendored parser. ${UPDATE}`);
});

test('vendored files are unchanged: the layout engine and the parser match their npm releases byte for byte', () => {
  const VENDOR = {
    // npm: elkjs@0.9.3, package/lib/elk.bundled.js
    'elk.bundled.js': 'b0745abd7f23cd91690a1587e377edbe19fd7233c783300290936720546216d4',
    'elkjs-LICENSE.md': null,
    'fonts/inter-LICENSE.txt': null,
    'fonts/inter-latin-ext-wght-normal.woff2': null,
    'fonts/inter-latin-wght-normal.woff2': null,
    'fonts/jetbrains-mono-LICENSE.txt': null,
    'fonts/jetbrains-mono-latin-ext-wght-normal.woff2': null,
    'fonts/jetbrains-mono-latin-wght-normal.woff2': null,
    // fp2 4.0: the parser. .mjs is only a new name: Node 18 needs it to read the file as an ES module
    // npm: tree-sitter-python@0.25.0, package/LICENSE, package/tree-sitter-python.wasm
    'tree-sitter/tree-sitter-python-LICENSE.txt': 'd724405ce238a22c0d35769c5a36b386ad5958192efe8bbb304fb2896254575f',
    'tree-sitter/tree-sitter-python.wasm': '16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47',
    // npm: tree-sitter-typescript@0.23.2, package/LICENSE, package/tree-sitter-tsx.wasm, package/tree-sitter-typescript.wasm
    'tree-sitter/tree-sitter-typescript-LICENSE.txt': '49bf33cf78ef5897e4e161ce1517df7de1ae5042a65b6bcfd44401e0fc606559',
    'tree-sitter/tree-sitter-tsx.wasm': '79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8',
    'tree-sitter/tree-sitter-typescript.wasm': '778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d',
    // npm: web-tree-sitter@0.27.3, package/LICENSE, package/web-tree-sitter.js, package/web-tree-sitter.wasm
    'tree-sitter/web-tree-sitter-LICENSE.txt': 'c5cfb43042b6b72045f4ba997834d0a7786d2793d91680868b5815b39f14fc78',
    'tree-sitter/web-tree-sitter.mjs': '033651f5f3b57e7690cdb9202b0b5dd8869f2d1defb3a8a81c4664ac04f08daf',
    'tree-sitter/web-tree-sitter.wasm': 'b64cf74c14a04c90fd4fc8a343632fd25a29ef9d91ae0ada0fe3eaf80cdcd658',
  };
  const dir = path.join(SKILL, 'assets', 'vendor');
  assert.deepEqual(allFiles(dir).sort(), Object.keys(VENDOR).sort(), `vendored files. ${UPDATE}`);
  assert.equal(sha256(path.join(dir, 'elk.bundled.js')), VENDOR['elk.bundled.js'], `elk.bundled.js changed. ${UPDATE}`);
  for (const [f, sha] of Object.entries(VENDOR)) if (f.startsWith('tree-sitter/')) assert.equal(sha256(path.join(dir, f)), sha, `${f} changed. ${UPDATE}`); // fp2 4.0
});

test('checksums tell an exact copy of a release from a changed one', async () => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-checksums-'));
  // fingerprints of this checkout (CHECKSUMS.txt itself is the last release's, so it's left alone)
  const list = path.join(tmp, 'list.txt'), copy = path.join(tmp, 'copy');
  const tool = (...args) => execFileSync(process.execPath, [path.join(REPO, 'tools', 'checksums.mjs'), ...args, '--list', list], { encoding: 'utf8' });
  const run = (dir) => { try { return { ok: true, out: tool('--check', dir) }; } catch (e) { return { ok: false, out: String(e.stdout) }; } };
  try {
    tool();
    // an exact copy of every file it lists
    const listed = read(list).split('\n').filter((l) => /^[0-9a-f]{64}  /.test(l)).map((l) => l.slice(66));
    for (const f of listed) { fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true }); fs.copyFileSync(path.join(REPO, f), path.join(copy, f)); }
    const same = run(copy);
    assert.ok(same.ok, same.out);
    assert.match(same.out, /all \d+ files are identical/);
    fs.appendFileSync(path.join(copy, 'skills', 'floorplan', 'scripts', 'build.mjs'), '\n// changed\n');
    fs.writeFileSync(path.join(copy, 'skills', 'floorplan', 'scripts', 'extra.mjs'), '');
    const diff = run(copy);
    assert.equal(diff.ok, false);
    assert.match(diff.out, /Changed:\n {2}skills\/floorplan\/scripts\/build\.mjs/);
    assert.match(diff.out, /Not in the release:\n {2}skills\/floorplan\/scripts\/extra\.mjs/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
