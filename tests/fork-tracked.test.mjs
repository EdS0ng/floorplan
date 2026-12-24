// fp2 (fork): tracked authored files. A map whose architecture.json says "git": "authored" leaves the files
// people write for git to track, so a fresh clone holds the map and refresh.mjs builds the rest. Without the
// key the whole map folder stays out of git, exactly as before. These tests use real git (init, commit and
// clone in temp folders) and never the configuration of whoever runs them. Everything here is a made-up seed swap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, SKILL, lib, makeProject, run, scanAndBuild, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';

const { GIT_MODES, AUTHORED_IGNORE, gitMode, gitModeError, gitModeOf, isAuthored, isUnbuiltClone, outsideMap } = await lib('tracked.mjs');
const { keepOutOfGit } = await lib('common.mjs');
const WORKFLOW = readJson(path.join(SKILL, 'workflow.json'));

// The two .gitignore files, written out here so a change to either one is a change to this file too.
const DEFAULT_IGNORE = '# Floorplan keeps its map out of git: this ignores everything in this folder, this file included.\n*\n';
const TRACKED_IGNORE = [
  '# Floorplan keeps the files people write in this folder in git, and ignores the ones it generates.',
  '# That is "git": "authored" in architecture.json. To stop, take that line out, run git rm -r --cached on this folder,',
  '# and build again.',
  '# The build rewrites this file.',
  '*',
  '!/.gitignore',
  '!/architecture.json',
  '!/custom-flows.json',
  '!/health-dismissed.json',
  '!/descriptions/',
  '!/descriptions/*.json',
  '!/plans/',
  '!/plans/*.json',
  '',
].join('\n');
const MISSING_KEY = 'floorplan/ is kept in git, but "git": "authored" is missing from architecture.json. The folder was left in tracked mode: its .gitignore was not changed. Put the key back at the top level of architecture.json. To stop keeping the map in git on purpose, leave the key out, run: git rm -r --cached floorplan  (this keeps the files on disk), then build again';
const DEFAULT_LINE = 'GIT  floorplan/ is kept out of git (it ignores itself)';
const TRACKED_LINE = 'GIT  floorplan/ leaves its authored files for git to track ("git": "authored"): architecture.json, custom-flows.json, health-dismissed.json, descriptions/ and plans/. The generated files stay ignored';

// ---------- git, on its own terms ----------
/** git in a folder; its output, trimmed at the end. */
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
/** A made-up author, no signing, no hooks and no line-end changes, set in the repo so nobody's own settings are used. */
function settle(dir) {
  git(dir, 'config', 'user.name', 'Map Tester');
  git(dir, 'config', 'user.email', 'map-tester@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'config', 'core.hooksPath', '.git/no-hooks');
  git(dir, 'config', 'core.autocrlf', 'false');
}
/** Makes `dir` a repo whose first branch is "main", whatever init.defaultBranch says on this machine. */
function initRepo(dir) {
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' });
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  settle(dir);
}
const commitAll = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); };
/** A fresh clone of a project, in a temp folder of its own. */
function cloneOf(from) {
  const to = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-test-'));
  execFileSync('git', ['clone', '-q', '--branch', 'main', from, to], { stdio: 'ignore' });
  settle(to);
  return to;
}
/** What `git status` lists, one "XY path" per line, every untracked file by name. */
const changes = (dir) => git(dir, 'status', '--porcelain', '-uall').split('\n').filter(Boolean);
/** The files git tracks under floorplan/, relative to it. */
const trackedInMap = (dir) => git(dir, 'ls-files', '--', 'floorplan').split('\n').filter(Boolean).map((p) => p.slice('floorplan/'.length));
/** The .gitignore line that decides a path under floorplan/ ("*" ignores it, a "!" line lets it in), or null when none does. */
function rule(dir, p) {
  try { return /^[^:]*:\d+:(.*)\t/.exec(git(dir, 'check-ignore', '-v', '--no-index', `floorplan/${p}`))[1]; } catch (e) { if (e.status === 1) return null; throw e; }
}

// ---------- the scripts ----------
/** Runs a script and keeps its exit code: { code, out, err, json }. */
function exec(script, root, args = [], env = {}) {
  const tryJson = (s) => { try { return JSON.parse(s); } catch { return undefined; } };
  try {
    const out = execFileSync(process.execPath, [path.join(SKILL, 'scripts', script), root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    return { code: 0, out, err: '', json: tryJson(out) };
  } catch (e) {
    if (e.status == null) throw e;
    return { code: e.status, out: String(e.stdout || ''), err: String(e.stderr || ''), json: tryJson(String(e.stdout || '')) };
  }
}
const UNATTENDED = { ...WORKFLOW.conventions.environment };
const build = (root, ...args) => run('build.mjs', root, '--no-claude-md', ...args);
const buildJson = (root) => JSON.parse(build(root, '--json'));
const status = (root) => JSON.parse(run('status.mjs', root, '--json'));
const gitLine = (report) => report.split('\n').find((l) => l.startsWith('GIT  '));
const ignoreFile = (root) => fs.readFileSync(path.join(root, 'floorplan', '.gitignore'), 'utf8');
const archFile = (root) => path.join(root, 'floorplan', 'architecture.json');
const setArch = (root, change) => { const a = readJson(archFile(root)); change(a); writeJson(archFile(root), a); };
/** The workflow workflow.json starts for a status, the way a driver picks it. */
const workflowFor = (state) => WORKFLOW.start.choose.find((c) => c.when[0].value.includes(state))?.workflow;

// ---------- the seed swap ----------
const FILES = {
  'package.json': JSON.stringify({ name: 'seed-swap', type: 'module', dependencies: { express: '^4.19.0' } }),
  'web/app.js': `import { listPackets } from './api.js';\nexport function start() { return listPackets(); }\n`,
  'web/api.js': `export const listPackets = () => fetch('/api/packets').then((r) => r.json());\n`,
  'server/index.js': [
    `import express from 'express';`,
    `import packets from './routes/packets.js';`,
    `const app = express();`,
    `app.use('/api', packets);`,
    `app.listen(3000);`,
  ].join('\n'),
  'server/routes/packets.js': [
    `import { Router } from 'express';`,
    `const router = Router();`,
    `/** Every seed packet on offer. */`,
    `router.get('/packets', async (req, res) => { res.json([]); });`,
    `export default router;`,
  ].join('\n'),
};
const ARCH = {
  project: { name: 'Seed swap', summary: 'Neighbours trade seed packets.' },
  nodes: [
    { id: 'site', label: 'Website', kind: 'ui', summary: 'The pages people use.', paths: ['web/**'] },
    { id: 'server', label: 'Server', kind: 'service', summary: 'Answers the website.', paths: ['server/**'] },
  ],
};
const DESCRIPTIONS = { files: { 'web/app.js': { name: 'Start page', description: 'Lists the packets on offer.' }, 'web/api.js': { name: 'Server calls', description: 'Asks the server for packets.' } } };
/**
 * The seed swap as one git repo with its code committed, and then its architecture.json written (with `mode` as
 * its "git" value, when given). Nothing is scanned or built yet, and nothing in floorplan/ is committed.
 */
function seedSwap(mode) {
  const root = makeProject(FILES);
  initRepo(root);
  commitAll(root, 'Add the seed swap');
  writeJson(archFile(root), { ...(mode ? { git: mode } : {}), ...ARCH });
  return root;
}
/** The seed swap, mapped, holding one of every file a map folder can hold. Nothing in floorplan/ is committed. */
function mappedSeedSwap(mode) {
  const root = seedSwap(mode);
  scanAndBuild(root);
  const map = path.join(root, 'floorplan');
  writeJson(path.join(map, 'descriptions', 'site.json'), DESCRIPTIONS);
  writeJson(path.join(map, 'plans', 'labels.json'), { $schema: 'floorplan/change-plan@1', id: 'labels', title: 'Print labels', request: 'Print a label for each packet', status: 'proposed', ops: [] });
  writeJson(path.join(map, 'custom-flows.json'), { flows: [] });
  writeJson(path.join(map, 'health-dismissed.json'), { dismissed: [] });
  writeJson(path.join(map, 'recent-work.json'), { updatedAt: '2026-01-01T00:00:00.000Z', tasks: [] });
  build(root, '--artifact');
  return root;
}
const AUTHORED = ['.gitignore', 'architecture.json', 'custom-flows.json', 'descriptions/site.json', 'health-dismissed.json', 'plans/labels.json'];
const GENERATED = ['.cache/scan.json', 'artifact.html', 'graph.json', 'index.html', 'page-safety.mjs', 'query.mjs', 'recent-work.json', 'seed-swap-map.html', 'serve.mjs', 'source.mjs'];

// ---------- the "git" value ----------
test('"git": "authored" is the only value, and it switches the mode on by itself', () => {
  assert.deepEqual(GIT_MODES, ['authored']);
  assert.equal(gitMode({ git: 'authored' }), 'authored');
  for (const arch of [{}, { git: 'Authored' }, { git: true }, { git: ['authored'] }, { lanes: [] }, null, []]) assert.equal(gitMode(arch), null, JSON.stringify(arch));
  assert.equal(gitModeError({ git: 'authored' }), null);
  assert.equal(gitModeError({}), null, 'the key is optional');
  for (const bad of ['tracked', '', true, null, 1, ['authored']]) assert.match(gitModeError({ git: bad }), /^git .* must be "authored" \(keep the files people write in git\), or left out to keep the whole map folder out of git/, JSON.stringify(bad));
  // the mode has nothing to do with lanes: a map with lanes and no "git" key stays out of git
  assert.equal(gitMode({ lanes: [{ id: 'web', label: 'Website', kind: 'ui' }] }), null);
});

test('any other "git" value is a build error that names the value and offers the right one', () => {
  const root = seedSwap('authord');
  try {
    run('scan.mjs', root);
    const r = exec('build.mjs', root, ['--no-claude-md', '--json']);
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.errors, ['git "authord" must be "authored" (keep the files people write in git), or left out to keep the whole map folder out of git — did you mean "authored"?']);
    assert.deepEqual(r.json.wrote, []);
    assert.match(exec('build.mjs', root, ['--no-claude-md']).out, /✗ 1 error\(s\) in floorplan\/architecture\.json:\n {2}- git "authord" must be "authored"/);
    // nothing was built, and the folder is still out of git
    assert.ok(!fs.existsSync(path.join(root, 'floorplan', 'graph.json')));
    assert.equal(ignoreFile(root), DEFAULT_IGNORE);
    setArch(root, (a) => { a.git = 'everything'; });
    assert.deepEqual(exec('build.mjs', root, ['--no-claude-md', '--json']).json.errors, ['git "everything" must be "authored" (keep the files people write in git), or left out to keep the whole map folder out of git'], 'no hint for a word that is nowhere near');
  } finally { cleanup(root); }
});

// ---------- the .gitignore ----------
test('the .gitignore says "*" and then lets the authored files back in, two lines to a folder', () => {
  assert.equal(AUTHORED_IGNORE, TRACKED_IGNORE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-test-'));
  try {
    // without an architecture.json, and with one that has no "git" key, the file is the one upstream writes
    assert.equal(keepOutOfGit(dir), null);
    assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), DEFAULT_IGNORE);
    writeJson(path.join(dir, 'architecture.json'), ARCH);
    keepOutOfGit(dir);
    assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), DEFAULT_IGNORE);
    // a caller that names no mode gets the mode of the map in the folder
    writeJson(path.join(dir, 'architecture.json'), { git: 'authored', ...ARCH });
    assert.equal(gitModeOf(dir), 'authored');
    keepOutOfGit(dir);
    assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), TRACKED_IGNORE);
    // and a caller that names one is obeyed (build.mjs passes the mode of the architecture.json it read)
    keepOutOfGit(dir, null);
    assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), DEFAULT_IGNORE);
    keepOutOfGit(dir, 'authored');
    assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), TRACKED_IGNORE);
  } finally { cleanup(dir); }
});

test('which paths are authored: the named files, and JSON files directly in descriptions/ and plans/', () => {
  for (const p of ['.gitignore', 'architecture.json', 'custom-flows.json', 'health-dismissed.json', 'descriptions/site.json', 'plans/labels.json']) assert.ok(isAuthored(p), p);
  for (const p of ['graph.json', 'index.html', 'recent-work.json', 'plan.json', '.cache/scan.json', 'descriptions/notes.txt', 'descriptions/old/site.json', 'plans/labels.md', '.cache/history/1/architecture.json', 'plans']) assert.ok(!isAuthored(p), p);
});

test('authored: git tracks the authored files and ignores every generated one', () => {
  const root = mappedSeedSwap('authored');
  try {
    const map = path.join(root, 'floorplan');
    execFileSync(process.execPath, [path.join(map, 'serve.mjs'), '--export'], { cwd: root, stdio: 'ignore' }); // an exported copy, seed-swap-map.html
    fs.writeFileSync(path.join(map, 'descriptions', 'notes.txt'), 'scratch');
    writeJson(path.join(map, 'descriptions', 'old', 'site.json'), DESCRIPTIONS);
    for (const p of [...AUTHORED, ...GENERATED]) assert.ok(fs.existsSync(path.join(map, p)), `${p} is there to be tracked or ignored`);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);

    // what git would take, before anything is added
    assert.deepEqual(changes(root), AUTHORED.map((p) => `?? floorplan/${p}`));
    git(root, 'add', '-A');
    assert.deepEqual(trackedInMap(root), AUTHORED);
    assert.deepEqual(changes(root), AUTHORED.map((p) => `A  floorplan/${p}`), 'and nothing else in the project changed');

    // each name, by the line of floorplan/.gitignore that decides it
    for (const p of AUTHORED) assert.match(rule(root, p), /^!\//, `${p} is let back in`);
    for (const p of [...GENERATED, '.cache', '.cache/worksheets/site.md', '.cache/server.json', 'plan.json', 'descriptions/notes.txt', 'descriptions/old', 'descriptions/old/site.json', 'plans/labels.md', '.cache/history/1/architecture.json', 'plans/descriptions/architecture.json']) {
      assert.equal(rule(root, p), '*', `${p} is ignored`);
    }
    commitAll(root, 'Add the map');
    assert.deepEqual(changes(root), []);
  } finally { cleanup(root); }
});

test('authored: the build says the authored files are for git, as a line and as data', () => {
  const root = mappedSeedSwap('authored');
  try {
    commitAll(root, 'Add the map');
    const b = buildJson(root);
    assert.equal(gitLine(b.report), TRACKED_LINE);
    assert.deepEqual(b.notes, { claudeLocalMd: null, git: null, gitMode: 'authored' }, 'tracked authored files are no warning');
    assert.ok(b.wrote.includes('floorplan/.gitignore'));
    assert.equal(gitLine(build(root)), TRACKED_LINE);
  } finally { cleanup(root); }
});

test('a second build, a scan and a refresh leave the committed .gitignore alone', () => {
  const root = mappedSeedSwap('authored');
  try {
    commitAll(root, 'Add the map');
    const file = path.join(root, 'floorplan', '.gitignore');
    const before = fs.statSync(file).mtimeMs;
    build(root);
    run('scan.mjs', root);
    run('refresh.mjs', root);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    assert.equal(fs.statSync(file).mtimeMs, before, 'the file was not written again');
    assert.deepEqual(changes(root), []);
    // an architecture.json that can't be read just now (half an edit) doesn't put a tracked map back out of git
    const good = fs.readFileSync(archFile(root), 'utf8');
    fs.writeFileSync(archFile(root), good.slice(0, -20));
    assert.equal(gitModeOf(path.join(root, 'floorplan')), 'authored');
    run('scan.mjs', root);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    fs.writeFileSync(archFile(root), good);
    // a checkout that turned the line ends into CRLF holds the same file
    fs.writeFileSync(file, TRACKED_IGNORE.replace(/\n/g, '\r\n'));
    build(root);
    assert.equal(ignoreFile(root), TRACKED_IGNORE.replace(/\n/g, '\r\n'));
  } finally { cleanup(root); }
});

test('a blueprint kept in git: plan.mjs keeps the .gitignore too', () => {
  const root = makeProject({});
  try {
    fs.cpSync(path.join(REPO, 'tests', 'fixtures', 'blueprint'), root, { recursive: true });
    setArch(root, (a) => { a.git = 'authored'; });
    // started, not drawn: still a blueprint for plan.mjs, not a clone for refresh.mjs
    assert.equal(isUnbuiltClone(path.join(root, 'floorplan')), false);
    assert.equal(status(root).state, 'blueprint-started');
    run('plan.mjs', root);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    assert.equal(gitLine(build(root)), TRACKED_LINE);
    run('plan.mjs', root);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    assert.equal(status(root).state, 'blueprint');
  } finally { cleanup(root); }
});

// ---------- a fresh clone ----------
test('a fresh clone of a map kept in git is a map: refresh.mjs builds it, and the clone stays clean', () => {
  const origin = mappedSeedSwap('authored');
  let clone;
  try {
    commitAll(origin, 'Add the map');
    const built = readGraph(origin);
    clone = cloneOf(origin);
    assert.deepEqual(fs.readdirSync(path.join(clone, 'floorplan'), { recursive: true }).map((p) => p.replace(/\\/g, '/')).filter((p) => !['descriptions', 'plans'].includes(p)).sort(), [...AUTHORED].sort(), 'the clone holds the authored files and nothing else');

    // status: a map, so a driver refreshes it instead of writing architecture.json again
    const s = status(clone);
    assert.deepEqual(s, { schema: 'floorplan/status-result@1', ok: true, state: 'map', legacy: false, built: false, text: s.text });
    assert.match(s.text, /^map kept in git, not built in this copy yet \(a fresh clone, for example\)/);
    assert.match(s.text, /run refresh\.mjs, which scans and builds it first, rather than starting over\. Leave architecture\.json as it is\./);
    assert.equal(workflowFor(s.state), 'refresh');
    assert.equal(isUnbuiltClone(path.join(clone, 'floorplan')), true);

    // refresh: scans and builds first, then reports like any refresh
    const r = exec('refresh.mjs', clone, ['--json'], UNATTENDED);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.map, true);
    assert.equal(r.json.build.ok, true);
    assert.deepEqual(r.json.changes.files, { new: 0, deleted: 0, moved: 0, edited: 0, digestChanged: 0 });
    assert.match(r.json.report, /this copy had no built map, as after a fresh clone/);
    const codes = r.json.next.map((n) => n.code);
    assert.ok(!codes.includes('first_map'), codes.join(', '));
    assert.deepEqual(codes, ['describe', 'recent_work'], 'server.json was never written, so two files and a route are still to describe');
    assert.equal(r.json.build.descriptions.files.described, 2, 'the descriptions came with the clone');

    // the same map: same nodes, same files, the committed descriptions on the cards
    const g = readGraph(clone);
    assert.equal(g.nodes.length, built.nodes.length);
    assert.deepEqual(g.nodes.map((n) => n.id), built.nodes.map((n) => n.id));
    assert.deepEqual(g.files.map((f) => f.p), built.files.map((f) => f.p));
    assert.equal(g.files.find((f) => f.p === 'web/app.js').name, 'Start page');
    for (const p of ['index.html', 'query.mjs', 'serve.mjs', 'page-safety.mjs']) assert.ok(fs.existsSync(path.join(clone, 'floorplan', p)), p);
    assert.deepEqual(changes(clone), [], 'building changed nothing git tracks, and left nothing for it to pick up');
    assert.equal(ignoreFile(clone), TRACKED_IGNORE);

    // from here on it is a built map like any other
    const after = status(clone);
    assert.equal(after.state, 'map');
    assert.equal(after.built, undefined);
    assert.equal(after.nodes, built.nodes.length);
    assert.deepEqual(after.repos, [{ path: '.', compared: true, sameCommit: true, changedFiles: 0, uncommitted: 0 }]);
    assert.doesNotMatch(run('refresh.mjs', clone), /this copy had no built map/);
  } finally { cleanup(origin); if (clone) cleanup(clone); }
});

test('a fresh clone is refreshed without --json too, with the build report and a NEXT list', () => {
  const origin = mappedSeedSwap('authored');
  let clone;
  try {
    commitAll(origin, 'Add the map');
    clone = cloneOf(origin);
    assert.match(run('status.mjs', clone), /^map kept in git, not built in this copy yet/);
    const out = run('refresh.mjs', clone);
    assert.match(out, /^Floorplan refresh — last map /);
    assert.match(out, /\(this copy had no built map, as after a fresh clone: it was scanned and built just now/);
    assert.match(out, /^✓ wrote floorplan\/index\.html/m);
    assert.match(out, /^NEXT\n {2}1\. Run describe\.mjs/m);
    assert.equal(readGraph(clone).nodes.length, readGraph(origin).nodes.length);
    assert.deepEqual(changes(clone), []);
  } finally { cleanup(origin); if (clone) cleanup(clone); }
});

test('a fresh clone whose architecture.json no longer builds is asked to fix it, never to start a first map', () => {
  const origin = mappedSeedSwap('authored');
  let clone;
  try {
    setArch(origin, (a) => { a.flows = [{ id: 'swap', title: 'Offer a packet', steps: [{ node: 'site', note: 'Someone lists a packet.' }, { node: 'server/routes/packets.js', note: 'The server stores it.' }] }]; });
    build(origin);
    commitAll(origin, 'Add the map');
    git(origin, 'rm', '-q', 'server/routes/packets.js');
    git(origin, 'commit', '-q', '-m', 'Drop the packets route');
    clone = cloneOf(origin);
    const committed = fs.readFileSync(archFile(clone), 'utf8');
    assert.equal(status(clone).state, 'map');

    const r = exec('refresh.mjs', clone, ['--json'], UNATTENDED);
    assert.equal(r.code, 1, 'unattended: a failed build is a failure');
    assert.equal(r.json.ok, false);
    assert.equal(r.json.map, true);
    assert.deepEqual(r.json.next.map((n) => n.code), ['fix_build']);
    assert.match(r.json.errors.join('\n'), /server\/routes\/packets\.js/);
    assert.deepEqual(r.json.next[0].errors, r.json.errors);
    assert.equal(r.json.build.ok, false);

    const plain = exec('refresh.mjs', clone);
    assert.equal(plain.code, 0, 'default: the failed build is a NEXT item, not an exit code');
    assert.match(plain.out, /✗ 1 error\(s\) in floorplan\/architecture\.json/);
    assert.match(plain.out, /\nNEXT\n {2}1\. Fix the build errors above in architecture\.json, then run refresh\.mjs again\./);
    // nothing was rewritten, and it is still a map to refresh
    assert.equal(fs.readFileSync(archFile(clone), 'utf8'), committed);
    assert.deepEqual(changes(clone), []);
    assert.equal(status(clone).state, 'map');

    // once the flow is fixed, the same command builds it
    setArch(clone, (a) => { a.flows = []; });
    assert.equal(exec('refresh.mjs', clone, ['--json'], UNATTENDED).json.ok, true);
    assert.equal(readGraph(clone).nodes.length, 2);
  } finally { cleanup(origin); if (clone) cleanup(clone); }
});

// ---------- descriptions a teammate wrote ----------
test('after a pull, a description a teammate already rewrote is not flagged again; one nobody touched is', () => {
  const origin = mappedSeedSwap('authored');
  let mate;
  try {
    writeJson(path.join(origin, 'floorplan', 'descriptions', 'server.json'), { files: { 'server/index.js': { name: 'Server', description: 'Starts the server.' }, 'server/routes/packets.js': { name: 'Packets', description: 'Lists packets.' } }, routes: { 'GET /api/packets': { name: 'List packets', description: 'Every packet on offer.' } } });
    build(origin);
    commitAll(origin, 'Add the map');
    mate = cloneOf(origin);
    run('refresh.mjs', mate);

    // two files get a new export; only one of them gets its description rewritten
    fs.appendFileSync(path.join(mate, 'web', 'app.js'), 'export const stop = () => null;\n');
    fs.appendFileSync(path.join(mate, 'web', 'api.js'), 'export const countPackets = () => 0;\n');
    const site = path.join(mate, 'floorplan', 'descriptions', 'site.json');
    const d = readJson(site);
    d.files['web/app.js'].description = 'Lists the packets on offer, and closes the page.';
    fs.writeFileSync(site, JSON.stringify(d, null, 2) + '\n');
    commitAll(mate, 'Let people close the page');
    git(origin, 'pull', '-q', mate, 'main');

    const r = JSON.parse(run('refresh.mjs', origin, '--json'));
    assert.equal(r.changes.files.digestChanged, 2);
    assert.equal(r.changes.descriptions.flagged, 1);
    const after = readJson(path.join(origin, 'floorplan', 'descriptions', 'site.json')).files;
    assert.deepEqual(after['web/app.js'], d.files['web/app.js'], 'written after this copy\'s last map, so it is about the new code');
    assert.equal(after['web/api.js'].review, 'new exports: countPackets');

    // once every changed file has its new description, a pull leaves the tracked files alone and asks for nothing
    git(origin, 'checkout', '-q', '--', 'floorplan');
    build(origin);
    fs.appendFileSync(path.join(mate, 'web', 'app.js'), 'export const again = () => null;\n');
    d.files['web/app.js'].description = 'Lists the packets on offer, closes the page and opens it again.';
    fs.writeFileSync(site, JSON.stringify(d, null, 2) + '\n');
    commitAll(mate, 'Let people open the page again');
    git(origin, 'pull', '-q', mate, 'main');
    const clean = JSON.parse(run('refresh.mjs', origin, '--json'));
    assert.equal(clean.changes.files.digestChanged, 1);
    assert.equal(clean.changes.descriptions.flagged, 0);
    assert.deepEqual(changes(origin), []);
    assert.ok(!clean.next.some((n) => n.code === 'describe'), JSON.stringify(clean.next));
    assert.equal(readGraph(origin).files.find((f) => f.p === 'web/app.js').d, d.files['web/app.js'].description);
  } finally { cleanup(origin); if (mate) cleanup(mate); }
});

/** The seed swap with its map committed, and a clone of it that is built: { mine, mate }. */
function pairOfCopies() {
  const mine = mappedSeedSwap('authored');
  commitAll(mine, 'Add the map');
  return { mine, mate: cloneOf(mine) };
}
const APP = 'web/app.js';
const siteFile = (root) => path.join(root, 'floorplan', 'descriptions', 'site.json');
const describe = (root, description, p = APP) => { const d = readJson(siteFile(root)); d.files[p].description = description; writeJson(siteFile(root), d); };
const addExport = (root, name, p = APP) => fs.appendFileSync(path.join(root, p), `export const ${name} = () => null;\n`);
/** The "review" notes a refresh leaves in the website's descriptions, by file. */
function reviews(root) {
  run('refresh.mjs', root);
  return Object.fromEntries(Object.entries(readJson(siteFile(root)).files).filter(([, v]) => v.review).map(([p, v]) => [p, v.review]));
}

test('after a pull, a description written before the last change to its file is flagged, whatever else its file got since', () => {
  const { mine, mate } = pairOfCopies();
  try {
    describe(mate, 'Shows every packet on offer.');
    commitAll(mate, 'Say it better');
    addExport(mate, 'stop');
    commitAll(mate, 'Let people close the page');
    // the file that holds it is the newest of all, but only another entry changed there
    describe(mate, 'Fetches the packets.', 'web/api.js');
    commitAll(mate, 'Say the other one better');
    git(mine, 'pull', '-q', mate, 'main');
    assert.deepEqual(reviews(mine), { [APP]: 'new exports: stop' });

    // described in a commit after the code: nothing to review
    git(mine, 'checkout', '-q', '--', 'floorplan');
    build(mine);
    addExport(mate, 'again');
    commitAll(mate, 'Let people open the page again');
    describe(mate, 'Shows every packet on offer \u2013 and "closes" or opens the page.');
    // spelled with an escape, the way some tools write JSON
    fs.writeFileSync(siteFile(mate), fs.readFileSync(siteFile(mate), 'utf8').replace('\u2013', '\\u2013'));
    commitAll(mate, 'Describe it');
    git(mine, 'pull', '-q', mate, 'main');
    assert.deepEqual(reviews(mine), {});
    assert.deepEqual(changes(mine), []);
  } finally { cleanup(mine); cleanup(mate); }
});

test('a description and a code change that met in a merge say nothing about each other, so it is flagged', () => {
  const { mine, mate } = pairOfCopies();
  try {
    git(mate, 'checkout', '-q', '-b', 'code');
    addExport(mate, 'stop');
    commitAll(mate, 'Let people close the page');
    git(mate, 'checkout', '-q', 'main');
    describe(mate, 'Shows every packet on offer.');
    commitAll(mate, 'Say it better');
    git(mate, 'merge', '-q', '--no-edit', 'code');
    git(mine, 'pull', '-q', mate, 'main');
    assert.deepEqual(reviews(mine), { [APP]: 'new exports: stop' });
  } finally { cleanup(mine); cleanup(mate); }
});

test('a description edited by hand before the code changed is flagged: not committed, half committed, or with no git', () => {
  const cases = {
    'nothing committed': () => {},
    'only the description committed': (root) => { git(root, 'add', 'floorplan'); git(root, 'commit', '-q', '-m', 'Say it better'); },
    'no git': (root) => fs.rmSync(path.join(root, '.git'), { recursive: true, force: true }),
  };
  for (const [name, then] of Object.entries(cases)) {
    const root = mappedSeedSwap('authored');
    try {
      commitAll(root, 'Add the map');
      describe(root, 'Shows every packet on offer.');
      addExport(root, 'stop');
      then(root);
      assert.deepEqual(reviews(root), { [APP]: 'new exports: stop' }, name);
    } finally { cleanup(root); }
  }
});

test('a file that moved and changed: its description is flagged unless it was rewritten with the move', () => {
  for (const together of [true, false]) {
    const { mine, mate } = pairOfCopies();
    try {
      describe(mate, 'Shows every packet on offer.');
      if (!together) commitAll(mate, 'Say it better');
      fs.mkdirSync(path.join(mate, 'web', 'pages'));
      git(mate, 'mv', APP, 'web/pages/app.js');
      addExport(mate, 'stop', 'web/pages/app.js');
      commitAll(mate, 'Move the page');
      const graph = path.join(mine, 'floorplan', 'graph.json'), g = readJson(graph);
      git(mine, 'pull', '-q', mate, 'main');
      // a map from before files had a digest pairs the two by their name alone, though the exports changed
      delete g.files.find((f) => f.p === APP).sig;
      writeJson(graph, g);
      assert.deepEqual(reviews(mine), together ? {} : { 'web/pages/app.js': 'moved from web/app.js; new exports: stop' });
    } finally { cleanup(mine); cleanup(mate); }
  }
});

test('a description that holds a masked secret, or spaces around it, still counts as the one the map carried', () => {
  const root = mappedSeedSwap('authored');
  const site = path.join(root, 'floorplan', 'descriptions', 'site.json');
  const token = ['ghp', '16C7e42F292c6912E7710c838347Ae178B4a'].join('_');
  try {
    const d = readJson(site);
    d.files['web/app.js'].description = `  Signs in with ${token}.  `;
    writeJson(site, d);
    build(root);
    assert.ok(!readGraph(root).files.find((f) => f.p === 'web/app.js').d.includes(token), 'the map masks it');
    fs.appendFileSync(path.join(root, 'web', 'app.js'), 'export const stop = () => null;\n');
    assert.equal(JSON.parse(run('refresh.mjs', root, '--json')).changes.descriptions.flagged, 1);
  } finally { cleanup(root); }
});

// ---------- switching ----------
test('a map switched to "authored" and back gets the right .gitignore each time', () => {
  const root = seedSwap();
  try {
    scanAndBuild(root);
    assert.equal(ignoreFile(root), DEFAULT_IGNORE);
    assert.deepEqual(changes(root), [], 'default: git sees nothing in floorplan/');

    setArch(root, (a) => { a.git = 'authored'; });
    assert.equal(gitLine(build(root)), TRACKED_LINE);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    assert.deepEqual(changes(root), ['?? floorplan/.gitignore', '?? floorplan/architecture.json'], 'authored: the two authored files are there to add');
    commitAll(root, 'Keep the map in git');
    assert.equal(buildJson(root).notes.git, null);

    // back to the default takes two steps: the key goes, and git stops tracking the folder
    setArch(root, (a) => { delete a.git; });
    assert.equal(buildJson(root).notes.git, MISSING_KEY, 'the key alone could have been lost by accident');
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    git(root, 'rm', '-r', '-q', '--cached', 'floorplan');
    assert.equal(gitLine(build(root)), DEFAULT_LINE);
    assert.equal(ignoreFile(root), DEFAULT_IGNORE);
    assert.deepEqual(changes(root).filter((l) => l.startsWith('??')), [], 'and the folder ignores itself again');
    assert.ok(fs.existsSync(archFile(root)), 'the files stayed on disk');
    assert.deepEqual(trackedInMap(root), []);
  } finally { cleanup(root); }
});

test('a committed map that lost its "git" key stays in tracked mode, with a warning that names the key', () => {
  const root = mappedSeedSwap('authored');
  let clone;
  try {
    commitAll(root, 'Add the map');
    // architecture.json written again from nothing, without the key
    writeJson(archFile(root), ARCH);
    run('scan.mjs', root);
    assert.equal(ignoreFile(root), TRACKED_IGNORE, 'the scan leaves the .gitignore alone');
    const b = buildJson(root);
    assert.equal(b.ok, true);
    assert.deepEqual(b.notes, { claudeLocalMd: null, git: MISSING_KEY });
    assert.equal(gitLine(b.report), `GIT  ! ${MISSING_KEY}`);
    assert.equal(ignoreFile(root), TRACKED_IGNORE);
    assert.deepEqual(changes(root), [' M floorplan/architecture.json'], 'and new authored files would still show');
    assert.equal(rule(root, 'descriptions/server.json'), '!/descriptions/*.json');

    // refresh.mjs says it too, and asks for the key first
    const NEXT_KEY = 'Put "git": "authored" back at the top level of architecture.json, then run build.mjs. This map is kept in git, and the key is missing. Leave it out only when the map is meant to leave git.';
    const said = run('refresh.mjs', root).split('\n');
    assert.ok(said.includes(`GIT  ! ${MISSING_KEY}`), said.join('\n'));
    assert.ok(said.includes(`  1. ${NEXT_KEY}`), said.join('\n'));
    assert.deepEqual(JSON.parse(run('refresh.mjs', root, '--json')).next[0], { code: 'restore_git_key', text: NEXT_KEY });

    // committed like that, a fresh clone is still a map to refresh, not a first map to write
    commitAll(root, 'Rework the map');
    clone = cloneOf(root);
    assert.equal(status(clone).state, 'map');
    assert.equal(exec('refresh.mjs', clone, ['--json'], UNATTENDED).json.build.notes.git, MISSING_KEY);
    assert.deepEqual(changes(clone), []);

    // with the key back, there is nothing to say
    setArch(root, (a) => { a.git = 'authored'; });
    assert.equal(gitLine(build(root)), TRACKED_LINE);
    const quiet = run('refresh.mjs', root);
    assert.doesNotMatch(quiet, /^GIT|"git": "authored"/m);
  } finally { cleanup(root); if (clone) cleanup(clone); }
});

test('a whole default map folder committed by hand, its .gitignore too, still gets the upstream warning', () => {
  const root = seedSwap();
  try {
    scanAndBuild(root);
    git(root, 'add', '-f', 'floorplan/.gitignore', 'floorplan/architecture.json');
    git(root, 'commit', '-q', '-m', 'Commit the map by hand');
    assert.equal(buildJson(root).notes.git, '2 file(s) in floorplan/ were committed to git before; they stay tracked until you run: git rm -r --cached floorplan  (this keeps the files on disk)');
    assert.equal(ignoreFile(root), DEFAULT_IGNORE);
  } finally { cleanup(root); }
});

test('authored: a generated file that got committed is a warning, with the command that untracks it', () => {
  const root = mappedSeedSwap('authored');
  try {
    fs.writeFileSync(path.join(root, 'floorplan', 'descriptions', 'notes.txt'), 'scratch');
    git(root, 'add', '-A');
    git(root, 'add', '-f', 'floorplan/graph.json', 'floorplan/.cache/scan.json', 'floorplan/recent-work.json', 'floorplan/descriptions/notes.txt');
    git(root, 'commit', '-q', '-m', 'Add the map, and too much of it');

    const b = buildJson(root);
    const warning = '4 generated file(s) in floorplan/ are committed to git ("git": "authored" keeps only the authored files there); they stay tracked until you run: git rm -r --cached -- floorplan/.cache floorplan/descriptions/notes.txt floorplan/graph.json floorplan/recent-work.json  (this keeps the files on disk)';
    assert.equal(b.notes.git, warning);
    assert.equal(b.notes.gitMode, 'authored');
    assert.equal(gitLine(b.report), `GIT  ! ${warning}`);
    // refresh.mjs passes the line on, and asks for no key: it is there
    const refreshed = JSON.parse(run('refresh.mjs', root, '--json'));
    assert.ok(refreshed.report.split('\n').some((l) => l.startsWith('GIT  ! ')), refreshed.report);
    assert.ok(!refreshed.next.some((n) => n.code === 'restore_git_key'));

    // the command it prints does what it says, and leaves the authored files tracked
    const command = /run: git (rm -r --cached -- .*?) {2}\(this keeps/.exec(warning)[1].split(' ');
    git(root, command[0], '-q', ...command.slice(1));
    git(root, 'commit', '-q', '-m', 'Untrack the generated files');
    for (const p of ['graph.json', '.cache/scan.json', 'recent-work.json', 'descriptions/notes.txt']) assert.ok(fs.existsSync(path.join(root, 'floorplan', p)), `${p} is still on disk`);
    assert.deepEqual(trackedInMap(root), AUTHORED);
    const clean = buildJson(root);
    assert.equal(clean.notes.git, null);
    assert.equal(gitLine(clean.report), TRACKED_LINE);
    assert.deepEqual(changes(root), []);
  } finally { cleanup(root); }
});

// ---------- the default, as it was ----------
test('default: without the key nothing changed, in the .gitignore, the report, the warning or the states', () => {
  const root = seedSwap();
  try {
    // an architecture.json with no map yet is still "unbuilt", and refresh.mjs still asks for a first map
    const s = status(root);
    assert.equal(s.state, 'unbuilt');
    assert.equal(s.built, undefined);
    assert.equal(s.text, 'architecture.json exists but was never built: run build.mjs.');
    assert.equal(workflowFor(s.state), 'first_map');
    assert.equal(isUnbuiltClone(path.join(root, 'floorplan')), false);
    const none = exec('refresh.mjs', root, ['--json'], UNATTENDED);
    assert.equal(none.code, 1);
    assert.equal(none.json.map, false);
    assert.deepEqual(none.json.next.map((n) => n.code), ['first_map']);
    assert.ok(!fs.existsSync(path.join(root, 'floorplan', '.cache')), 'and it scanned nothing');

    scanAndBuild(root);
    assert.equal(ignoreFile(root), DEFAULT_IGNORE);
    const b = buildJson(root);
    assert.equal(gitLine(b.report), DEFAULT_LINE);
    assert.deepEqual(b.notes, { claudeLocalMd: null, git: null });
    assert.deepEqual(changes(root), [], 'git sees nothing in floorplan/');
    assert.equal(rule(root, 'architecture.json'), '*');
    assert.equal(rule(root, '.gitignore'), '*');

    // files committed there before still get upstream's warning, word for word
    git(root, 'add', '-f', 'floorplan/architecture.json');
    git(root, 'commit', '-q', '-m', 'Commit the architecture by hand');
    const warned = buildJson(root);
    assert.equal(warned.notes.git, '1 file(s) in floorplan/ were committed to git before; they stay tracked until you run: git rm -r --cached floorplan  (this keeps the files on disk)');
    assert.deepEqual(Object.keys(warned.notes), ['claudeLocalMd', 'git']);
    assert.equal(ignoreFile(root), DEFAULT_IGNORE);
  } finally { cleanup(root); }
});

// ---------- the map's own files are not the project's work ----------
test('status.mjs and recent.mjs leave the map folder out of the project\'s changes', () => {
  const root = mappedSeedSwap('authored');
  try {
    commitAll(root, 'Add the map');
    scanAndBuild(root); // the map now records this commit
    const repo = () => status(root).repos[0];
    const recent = () => JSON.parse(run('recent.mjs', root, '--json')).repos;
    const recentPaths = () => recent().flatMap((r) => [...r.uncommitted.map((u) => u.path), ...r.commits.flatMap((c) => c.files.map((f) => f.path))]);
    assert.deepEqual(repo(), { path: '.', compared: true, sameCommit: true, changedFiles: 0, uncommitted: 0 });

    // an edit to the map's own files is a change in git, but not project work
    setArch(root, (a) => { a.nodes[0].summary = 'The pages people use to trade.'; });
    writeJson(path.join(root, 'floorplan', 'descriptions', 'server.json'), { files: {} });
    assert.deepEqual(changes(root), [' M floorplan/architecture.json', '?? floorplan/descriptions/server.json']);
    assert.equal(repo().uncommitted, 0);
    assert.deepEqual(recent().flatMap((r) => r.uncommitted), []);
    assert.doesNotMatch(run('recent.mjs', root), /uncommitted:/);

    // nor is a commit that touches nothing else
    commitAll(root, 'Reword the map');
    assert.deepEqual(repo(), { path: '.', compared: true, sameCommit: false, changedFiles: 0, uncommitted: 0 });
    assert.ok(!recent().some((r) => r.commits.some((c) => c.subject === 'Reword the map')), 'a map-only commit is not recent work');

    // real work still shows, without the map files that came with it
    fs.appendFileSync(path.join(root, 'web', 'app.js'), '// greet people by name\n');
    setArch(root, (a) => { a.nodes[1].summary = 'Answers the website and keeps the packets.'; });
    assert.equal(repo().uncommitted, 1);
    assert.deepEqual(recent().flatMap((r) => r.uncommitted.map((u) => u.path)), ['web/app.js']);
    commitAll(root, 'Greet people by name');
    assert.deepEqual(repo(), { path: '.', compared: true, sameCommit: false, changedFiles: 1, uncommitted: 0 });
    assert.match(run('status.mjs', root), /1 file\(s\) changed since [0-9a-f]{7}\n {4}e\.g\. web\/app\.js$/m);
    const commits = recent().flatMap((r) => r.commits);
    assert.deepEqual(commits.filter((c) => c.subject === 'Greet people by name').map((c) => c.files.map((f) => f.path)), [['web/app.js']]);
    assert.ok(recentPaths().every((p) => !p.startsWith('floorplan/')), recentPaths().join(', '));
  } finally { cleanup(root); }
});

test('the map folder is left out only of the repo that holds it', () => {
  const at = (...p) => path.join(os.tmpdir(), 'seed-swap', ...p);
  assert.deepEqual(outsideMap(at(), at('floorplan')), ['--', '.', ':(exclude)floorplan']);
  assert.deepEqual(outsideMap(at(), at('show-code')), ['--', '.', ':(exclude)show-code']);
  // repos side by side under the root: the map folder is next to them, in none of them
  assert.deepEqual(outsideMap(at('server'), at('floorplan')), []);
  assert.deepEqual(outsideMap(at('floorplan'), at('floorplan')), []);
});
