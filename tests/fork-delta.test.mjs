// fp2 (fork): the change delta. delta.mjs maps the code at a base commit and the code now, and says what changed
// on the map and at which altitude. The next build draws a fresh one as recent work. These tests use real git
// repos in temp folders and never the configuration of whoever runs them. Everything here is a made-up bike shed
// that lends out bicycles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { SKILL, lib, makeProject, run, scanAndBuild, readJson, writeJson, readGraph, cleanup } from './helpers.mjs';

const { ALTITUDES, MIN_PAIR_BYTES, compareMaps, inferBase, deltaTask, refProblem, resolveBase, changedFiles, comparableArch, withDeltaTask } = await lib('delta.mjs');

// ---------- git and the scripts ----------
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
function initRepo(dir) {
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' });
  git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  for (const [k, v] of [['user.name', 'Map Tester'], ['user.email', 'map-tester@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.git/no-hooks'], ['core.autocrlf', 'false']]) git(dir, 'config', k, v);
}
const commitAll = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };

/** A temp folder for one run, so what a run leaves behind can be counted. */
const newTmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-test-tmp-')));
const envWith = (tmp) => ({ ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp });
/** Runs delta.mjs --json; { code, json, left } where `left` is what is still in its temp folder. */
function delta(root, ...args) {
  const tmp = newTmp();
  let code = 0, out;
  try { out = execFileSync(process.execPath, [path.join(SKILL, 'scripts', 'delta.mjs'), root, '--json', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: envWith(tmp) }); }
  catch (e) { code = e.status; out = String(e.stdout); }
  const left = fs.readdirSync(tmp);
  cleanup(tmp);
  return { code, json: JSON.parse(out), left };
}
const worktrees = (root) => git(root, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
const build = (root) => run('build.mjs', root, '--no-claude-md');
const query = (root, ...args) => JSON.parse(execFileSync(process.execPath, [path.join(root, 'floorplan', 'query.mjs'), ...args], { encoding: 'utf8' }));

// ---------- the bike shed ----------
const FILES = {
  'package.json': JSON.stringify({ name: 'bike-shed', type: 'module' }),
  'web/loans/page.js': `import { request } from './request.js';\nexport function page() { return request(); }\n`,
  'web/loans/request.js': `export function request() { return 'loan'; }\n`,
  'web/repairs/form.js': `export function form() { return 'repair'; }\n`,
  'server/loans/ledger.js': `import { stamp } from '../../shared/clock.js';\nexport function lend() { return stamp(); }\n`,
  'server/loans/fines.js': `export function fine() { return 3; }\n`,
  'server/loans/ledger.test.js': `import { lend } from './ledger.js';\nlend();\n`,
  'server/repairs/bench.js': `export function mend() { return 'mended'; }\n`,
  'shared/clock.js': `export function stamp() { return 0; }\nfunction tick() { return 1; }\n`,
};
const ARCH = {
  git: 'authored',
  project: { name: 'Bike shed', summary: 'Neighbours borrow bicycles.' },
  lanes: [{ id: 'web', label: 'Web', kind: 'ui' }, { id: 'server', label: 'Server', kind: 'service' }, { id: 'shared', label: 'Shared', kind: 'library' }],
  nodes: [
    { id: 'shed', label: 'Shed', kind: 'service', summary: 'Everything.' },
    { id: 'loans', parent: 'shed', label: 'Loans', kind: 'feature', summary: 'Borrowing.' },
    { id: 'loans.pages', parent: 'loans', label: 'Loan pages', lane: 'web', summary: 'Pages.', paths: ['web/loans/**'] },
    { id: 'loans.ledger', parent: 'loans', label: 'Ledger', lane: 'server', summary: 'Who has what.', paths: ['server/loans/**'] },
    { id: 'repairs', parent: 'shed', label: 'Repairs', kind: 'feature', summary: 'Mending.' },
    { id: 'repairs.pages', parent: 'repairs', label: 'Repair pages', lane: 'web', summary: 'Forms.', paths: ['web/repairs/**'] },
    { id: 'repairs.bench', parent: 'repairs', label: 'Bench', lane: 'server', summary: 'The work.', paths: ['server/repairs/**'] },
    { id: 'base', parent: 'shed', label: 'Clock', lane: 'shared', role: 'shared', summary: 'The time.', paths: ['shared/**'] },
    { id: 'bank', label: 'Bank', kind: 'external', summary: 'Takes payments.', packages: ['bank-kit'] },
  ],
};
const archFile = (root) => path.join(root, 'floorplan', 'architecture.json');
const setArch = (root, change) => { const a = readJson(archFile(root)); change(a); writeJson(archFile(root), a); };
const write = (root, p, text) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), text); };
const append = (root, p, text) => fs.appendFileSync(path.join(root, p), text);
const move = (root, from, to) => { write(root, to, fs.readFileSync(path.join(root, from), 'utf8')); fs.rmSync(path.join(root, from)); };
/** The bike shed as a repo with one commit, its architecture.json in it unless `mapped` is false. */
function shed({ mapped = true } = {}) {
  const root = makeProject(FILES);
  initRepo(root);
  if (mapped) { writeJson(archFile(root), ARCH); fs.writeFileSync(path.join(root, 'floorplan', '.gitignore'), '*\n!/architecture.json\n!/.gitignore\n'); }
  commitAll(root, 'Open the shed');
  if (!mapped) writeJson(archFile(root), ARCH);
  return root;
}
/** Runs `change` on a fresh bike shed and returns the delta, checking that nothing is left behind. */
function deltaOf(change, opts = {}, ...args) {
  const root = shed(opts);
  try {
    change(root);
    const r = delta(root, '--no-build', ...args);
    assert.equal(r.code, 0, r.json.report);
    assert.deepEqual(r.left, [], 'the temp folder is empty again');
    assert.equal(worktrees(root), 1, 'only the repo itself is a worktree');
    assert.deepEqual(readJson(path.join(root, 'floorplan', '.cache', 'delta.json')), r.json.delta);
    return r.json.delta;
  } finally { cleanup(root); }
}
const paths = (list) => list.map((f) => f.path);

// ---------- one case per altitude ----------
test('none: nothing changed', () => {
  const d = deltaOf(() => {});
  assert.equal(d.altitude, 'none');
  assert.deepEqual(d.why, ['No file changed, and no part of the map changed.']);
  assert.equal(d.arch, 'base');
  assert.equal(d.head.uncommitted, false);
  assert.deepEqual(d.touched, { modules: [], domains: [] });
  assert.deepEqual(d.warnings, []);
});

test('code: a file is edited, added or removed inside its module', () => {
  const d = deltaOf((root) => {
    append(root, 'server/loans/ledger.js', '// a remark\n');
    write(root, 'web/repairs/list.js', 'export const list = [];\n');
    fs.rmSync(path.join(root, 'server/loans/fines.js'));
  });
  assert.equal(d.altitude, 'code');
  assert.deepEqual(d.files.edited, [{ path: 'server/loans/ledger.js', node: 'loans.ledger' }]);
  assert.deepEqual(d.files.added, [{ path: 'web/repairs/list.js', node: 'repairs.pages' }]);
  assert.deepEqual(d.files.removed, [{ path: 'server/loans/fines.js', node: 'loans.ledger' }]);
  assert.deepEqual(d.why, ['1 file added: web/repairs/list.js', '1 file removed: server/loans/fines.js', '1 file edited: server/loans/ledger.js']);
  assert.deepEqual(d.touched, { modules: ['loans.ledger', 'repairs.pages'], domains: ['loans', 'repairs'] });
  assert.equal(d.head.uncommitted, true);
});

test('code: a file the map does not hold, and a rename inside a module', () => {
  const off = deltaOf((root) => write(root, 'NOTES.md', 'Hello\n'));
  assert.equal(off.altitude, 'code');
  assert.deepEqual(off.files.offMap, [{ path: 'NOTES.md', change: 'added' }]);
  assert.deepEqual(off.why, ['1 changed file not on the map']);
  // not in git yet, so git shows a file that left and one that came: the content pairs them
  const renamed = deltaOf((root) => move(root, 'server/repairs/bench.js', 'server/repairs/stand.js'));
  assert.equal(renamed.altitude, 'code');
  assert.deepEqual(renamed.files.renamed, [{ path: 'server/repairs/stand.js', node: 'repairs.bench', was: { path: 'server/repairs/bench.js', node: 'repairs.bench' } }]);
  assert.deepEqual([renamed.files.added, renamed.files.removed, renamed.files.edited], [[], [], []]);
});

test('module: a file moved to another module, with git\'s rename or without it', () => {
  for (const staged of [false, true]) {
    const d = deltaOf((root) => { move(root, 'server/loans/fines.js', 'server/repairs/fines.js'); if (staged) git(root, 'add', '-A'); });
    assert.equal(d.altitude, 'module');
    assert.deepEqual(d.files.moved, [{ path: 'server/repairs/fines.js', node: 'repairs.bench', was: { path: 'server/loans/fines.js', node: 'loans.ledger' } }]);
    assert.deepEqual([d.files.added, d.files.removed, d.files.renamed], [[], [], []]);
    assert.deepEqual(d.why, ['server/repairs/fines.js moved from Ledger to Bench']);
    assert.deepEqual(d.touched, { modules: ['loans.ledger', 'repairs.bench'], domains: ['loans', 'repairs'] });
  }
});

test('code: an empty or tiny file that goes and another like it that comes are two files, not one that moved', () => {
  for (const text of ['', 'export {};\n']) for (const staged of [false, true]) {
    const root = shed();
    try {
      write(root, 'server/loans/old/index.js', text);
      commitAll(root, 'Add a small file');
      fs.rmSync(path.join(root, 'server/loans/old/index.js'));
      write(root, 'server/repairs/new/index.js', text);
      if (staged) git(root, 'add', '-A');
      if (staged) assert.equal(changedFiles(root, 'HEAD', path.join(root, 'floorplan')).renamed.length, 1, 'git itself pairs them');
      const d = delta(root, '--no-build', '--base', 'HEAD').json.delta;
      assert.equal(d.altitude, 'code');
      assert.deepEqual([d.files.moved, d.files.renamed], [[], []]);
      assert.deepEqual([d.files.added, d.files.removed], [[{ path: 'server/repairs/new/index.js', node: 'repairs.bench' }], [{ path: 'server/loans/old/index.js', node: 'loans.ledger' }]]);
    } finally { cleanup(root); }
  }
  assert.ok(Object.values(FILES).every((t) => t.length >= MIN_PAIR_BYTES), 'one line of real code is enough to pair');
});

test('module: a new link between modules of one domain', () => {
  const d = deltaOf((root) => append(root, 'web/loans/page.js', `import { fine } from '../../server/loans/fines.js';\n`));
  assert.equal(d.altitude, 'module');
  assert.deepEqual(d.links, { system: { added: [], removed: [] }, domain: { added: [], removed: [] }, module: { added: [{ from: 'loans.pages', to: 'loans.ledger', kind: 'import' }], removed: [] } });
  assert.deepEqual(d.why, ['New link between modules: Loan pages → Ledger (import)']);
});

test('module: a new module, and a module in another lane', () => {
  const added = deltaOf((root) => setArch(root, (a) => a.nodes.push({ id: 'loans.fines', parent: 'loans', label: 'Fines', lane: 'server', summary: 'Late fees.', paths: ['server/loans/fines.js'] })));
  assert.equal(added.altitude, 'module');
  assert.deepEqual(added.nodes.added, [{ id: 'loans.fines', label: 'Fines', parent: 'loans', level: 'module', role: 'product', lane: 'server', kind: 'service' }]);
  assert.deepEqual(added.why, ['New module: Fines', 'server/loans/fines.js moved from Ledger to Fines']);
  const lane = deltaOf((root) => setArch(root, (a) => { a.nodes.find((n) => n.id === 'repairs.bench').lane = 'shared'; }));
  assert.equal(lane.altitude, 'module');
  assert.deepEqual(lane.nodes.changed[0].fields, { lane: { from: 'server', to: 'shared' }, kind: { from: 'service', to: 'library' } });
  assert.deepEqual(lane.why, ['Bench changed lane: server → shared']);
});

test('module: an interface changed, when another module imports the file', () => {
  const d = deltaOf((root) => append(root, 'shared/clock.js', 'export function sleep() {}\n'));
  assert.equal(d.altitude, 'module');
  assert.deepEqual(d.interfaces, [{ path: 'shared/clock.js', node: 'base', added: ['sleep'], removed: [], usedBy: ['loans.ledger'] }]);
  assert.deepEqual(d.why, ['shared/clock.js changed what it exports (+sleep), and Ledger imports it']);
  // a comment or a private function is no interface, and neither is an export only its own module or a test reads
  for (const change of [
    (root) => write(root, 'shared/clock.js', `/** Tells the time. */\n${FILES['shared/clock.js'].replace('tick', 'tock')}`),
    (root) => append(root, 'web/loans/request.js', 'export const again = 1;\n'),
    (root) => append(root, 'server/loans/ledger.js', 'export const again = 1;\n'),
  ]) {
    const quiet = deltaOf(change);
    assert.equal(quiet.altitude, 'code');
    assert.deepEqual(quiet.interfaces, []);
  }
});

// scan.mjs runs before the temp folder has an architecture.json, so on both sides the build reads the leaves
test('module: a signature changed in a file with leaves, and not a body or a private function; a file with a gap is named', () => {
  const TARIFF = 'export function fee(days: number): number;\nexport function fee(days: string): number;\nexport function fee(days: any) { return rate(days); }\nfunction rate(days: number) { return days; }\n';
  const USER = "import { fee } from '../../shared/tariff';\nexport const bill = () => fee(1);\n";
  /** The delta of a change to shared/tariff.ts, which another module imports. */
  const after = (from, to, opts) => deltaOf((root) => {
    write(root, 'shared/tariff.ts', TARIFF + (opts?.more || ''));
    write(root, 'server/loans/bill.ts', USER);
    commitAll(root, 'Charge for loans');
    assert.ok(TARIFF.includes(from));
    write(root, 'shared/tariff.ts', TARIFF.replace(from, to) + (opts?.more || ''));
  }, opts);
  const changed = [{ path: 'shared/tariff.ts', node: 'base', added: [], removed: [], changed: ['fee'], usedBy: ['loans.ledger'] }];
  // the second overload; and the same against a base with no map in it
  for (const opts of [{}, { mapped: false }]) {
    const d = after('days: string', 'days: boolean', opts);
    assert.equal(d.altitude, 'module');
    assert.deepEqual(d.interfaces, changed);
    assert.deepEqual(d.why, ['shared/tariff.ts changed what it exports (fee changed), and Ledger imports it']);
    assert.match(deltaTask(d, (id) => id).items.find((i) => i.ref === 'f:shared/tariff.ts').note, /Changed exports: fee changed\. Used by loans\.ledger/);
  }
  const quiet = [
    after('return rate(days)', 'return rate(days) + 1'),
    after('rate(days: number)', 'rate(days: string)'),
  ];
  for (const d of quiet) assert.deepEqual([d.altitude, d.interfaces, paths(d.files.edited), d.warnings], ['code', [], ['shared/tariff.ts'], []]);
  // syntax the parser doesn't know, and a file it leaves out: the change can't be seen, and the delta says so
  for (const more of ['export const = ;\n', `const deep = ${'['.repeat(1500)}${']'.repeat(1500)};\n`]) {
    const d = after('days: string', 'days: boolean', { more });
    assert.deepEqual([d.altitude, d.interfaces], ['code', []]);
    assert.deepEqual(d.warnings, ['Compared by the names of their exports only: 1 edited file (shared/tariff.ts). Their declarations are missing or incomplete on one side, so a changed signature there does not show.']);
  }
});

/** The delta of a change to one file of the shared part, which `user` in another part imports. */
const editOf = (file, was, now, user) => deltaOf((root) => {
  for (const [p, text] of Object.entries({ [file]: was, ...user })) write(root, p, text);
  commitAll(root, 'Before');
  write(root, file, now);
});

test('module: a field of an exported class is an interface, and a value or the layout is not', () => {
  const user = { 'server/loans/bill.ts': "import { Tariff } from '../../shared/tariff';\nexport const bill = () => new Tariff();\n" };
  const WAS = 'export class Tariff {\n  rate: number = 1;\n}\nexport interface Rate { days: number }\nexport const FEE = 1;\n';
  const field = editOf('shared/tariff.ts', WAS, WAS.replace('number = 1', 'string = "1"'), user);
  assert.deepEqual([field.altitude, field.interfaces[0]?.changed], ['module', ['Tariff']]);
  const quiet = editOf('shared/tariff.ts', WAS, WAS.replace('= 1', '= 2').replace('{ days: number }', '{\n  days: number;\n}').replace('FEE = 1', 'FEE = 2'), user);
  assert.deepEqual([quiet.altitude, quiet.interfaces, quiet.warnings], ['code', [], []]);
});

test('module: the interface of a Python file: signatures and fields, and no variable that __all__ does not list', () => {
  const user = { 'shared/__init__.py': '', 'server/loans/bill.py': 'from shared.tariff import fee\n\ndef bill():\n    return fee(1)\n' };
  const WAS = '@dataclass\nclass Tariff:\n    days: int\n\ndef fee(days: int):\n    return days\n';
  const of = (now) => editOf('shared/tariff.py', WAS, now, user);
  assert.deepEqual(of(WAS.replace('days: int)', 'days: str)')).interfaces, [{ path: 'shared/tariff.py', node: 'base', added: [], removed: [], changed: ['fee'], usedBy: ['loans.ledger'] }]);
  assert.deepEqual(of(WAS.replace('    days: int\n', '    days: str\n')).interfaces[0]?.changed, ['Tariff']);
  const quiet = of(`import logging\n\nlogger = logging.getLogger(__name__)\n${WAS.replace('return days', 'return days + 1')}`);
  assert.deepEqual([quiet.altitude, quiet.interfaces, quiet.warnings], ['code', [], []]);
  assert.deepEqual(of(`__all__ = ["RATE", "fee"]\nRATE = 1\n${WAS}`).interfaces[0]?.added, ['RATE']);
});

test('a base whose map declares no lanes: its files are compared by name, so nothing looks newly exported', () => {
  const d = deltaOf((root) => {
    // the regexes find neither of these two, and the leaves find both
    write(root, 'shared/rates.ts', 'export const { low, high } = table;\nexport default { low: 1 };\nexport function rate(days: number) {}\n');
    write(root, 'shared/more.ts', 'export function more() {}\n');
    write(root, 'server/loans/bill.ts', "import { low } from '../../shared/rates';\nimport { more } from '../../shared/more';\nexport const bill = () => more(low);\n");
    const { lanes, ...arch } = ARCH;
    writeJson(archFile(root), { ...arch, nodes: arch.nodes.map(({ lane, role, ...n }) => ({ ...n, kind: n.kind || lanes.find((l) => l.id === lane).kind })) });
    commitAll(root, 'A map without lanes');
    writeJson(archFile(root), ARCH);
    write(root, 'shared/more.ts', 'export function more(n: number) {}\n');
  });
  assert.deepEqual(d.interfaces, []);
  assert.match(d.warnings.join('\n'), /declares no lanes/);
  assert.match(d.warnings.join('\n'), /names of their exports only: 1 edited file \(shared\/more\.ts\)/);
});

test('an edited file that grew too large to read is named, not passed over', () => {
  const d = editOf('shared/tariff.ts', 'export function fee() {}\n', `export function fee(days: number) {}\n${'// more\n'.repeat(400000)}`, {});
  assert.deepEqual([d.interfaces, d.warnings], [[], ['Too large to read, so what they export was not compared: 1 edited file (shared/tariff.ts).']]);
});

test('domain: a new link between domains, a new domain, and a domain in another role', () => {
  const link = deltaOf((root) => append(root, 'server/loans/ledger.js', `import { mend } from '../repairs/bench.js';\n`));
  assert.equal(link.altitude, 'domain');
  assert.deepEqual(link.links.domain.added, [{ from: 'loans', to: 'repairs', kind: 'import' }]);
  assert.deepEqual(link.links.module.added, [{ from: 'loans.ledger', to: 'repairs.bench', kind: 'import' }]);
  assert.deepEqual(link.why, ['New link between domains: Loans → Repairs (import)']);
  const domain = deltaOf((root) => setArch(root, (a) => a.nodes.push({ id: 'club', parent: 'shed', label: 'Club', kind: 'feature', summary: 'Members.' })));
  assert.equal(domain.altitude, 'domain');
  assert.deepEqual(domain.why, ['New domain: Club']);
  const role = deltaOf((root) => setArch(root, (a) => { a.nodes.find((n) => n.id === 'repairs').role = 'tooling'; }));
  assert.equal(role.altitude, 'domain');
  assert.deepEqual(role.why, ['Repairs changed role: product → tooling']);
});

test('system: a system, a lane, or a link to an external', () => {
  const link = deltaOf((root) => append(root, 'server/loans/fines.js', `import { pay } from 'bank-kit';\n`));
  assert.equal(link.altitude, 'system');
  assert.deepEqual(link.links.system.added, [{ from: 'shed', to: 'bank', kind: 'import' }]);
  assert.deepEqual(link.why, ['New link between systems: Shed → Bank (import)']);
  const more = deltaOf((root) => setArch(root, (a) => {
    a.nodes.push({ id: 'kiosk', label: 'Kiosk', kind: 'service', summary: 'By the gate.' });
    a.lanes.push({ id: 'jobs', label: 'Jobs', kind: 'worker' });
  }));
  assert.equal(more.altitude, 'system');
  assert.deepEqual(more.lanes, { added: ['jobs'], removed: [] });
  assert.deepEqual(more.why, ['New lane: jobs', 'New system: Kiosk']);
});

test('a change to tests only is code, even when a test reaches into another domain', () => {
  const d = deltaOf((root) => append(root, 'server/loans/ledger.test.js', `import { mend } from '../repairs/bench.js';\nmend();\n`));
  assert.equal(d.altitude, 'code');
  assert.deepEqual(d.tests.edited, [{ path: 'server/loans/ledger.test.js', node: 'loans.ledger' }]);
  assert.deepEqual(d.files.edited, []);
  assert.deepEqual(d.links.module, { added: [], removed: [] });
  assert.deepEqual(d.why, ['1 test file edited: server/loans/ledger.test.js']);
});

// ---------- the base ----------
test('a base without an architecture.json is mapped with today\'s, and says so', () => {
  const d = deltaOf((root) => append(root, 'server/loans/fines.js', '// more\n'), { mapped: false });
  assert.equal(d.arch, 'current');
  assert.equal(d.altitude, 'code');
  assert.match(d.warnings.join('\n'), /main has no committed architecture\.json, so today's was used for both sides/);
});

/** A bike shed whose web/repairs/ folder was called web/mending/ at the base, and no map in git. `then` changes the base. */
function renamedShed(then, change, body, { staged = true } = {}) {
  const root = makeProject({ ...FILES, 'web/repairs/form.js': `import { mend } from '../../server/repairs/bench.js';\nimport { stamp } from './index.js';\nexport function form() { return mend(stamp); }\n`, 'web/repairs/form.test.js': `import { form } from './form.js';\nform();\n`, 'web/repairs/index.js': `export { stamp } from '../../shared/clock.js';\n` });
  try {
    initRepo(root);
    fs.renameSync(path.join(root, 'web/repairs'), path.join(root, 'web/mending'));
    then?.(root);
    commitAll(root, 'Open the shed');
    fs.renameSync(path.join(root, 'web/mending'), path.join(root, 'web/repairs'));
    writeJson(archFile(root), ARCH);
    change?.(root);
    if (staged) git(root, 'add', '-A');
    const r = delta(root, '--no-build');
    assert.equal(r.code, 0, r.json.report);
    body(r.json.delta);
  } finally { cleanup(root); }
}

test('a base without a map: a renamed folder is a rename, not new links and files from nowhere', () => {
  for (const staged of [true, false]) renamedShed(null, null, (d) => {
    assert.deepEqual([d.arch, d.altitude], ['current', 'code'], JSON.stringify(d.why));
    assert.deepEqual([d.links.domain, d.links.module], [{ added: [], removed: [] }, { added: [], removed: [] }]);
    assert.deepEqual([d.nodes.added, d.files.moved, d.tests.moved], [[], [], []]);
    assert.deepEqual([paths(d.files.renamed), paths(d.tests.renamed)], [['web/repairs/form.js', 'web/repairs/index.js'], ['web/repairs/form.test.js']]);
    assert.match(d.warnings.join('\n'), /used for both sides\. Today's globs do not cover 2 files of the base, and 2 of them count as in the part that owns the renamed file now\./);
  }, { staged });
  // what is new besides the rename still shows, and so does a base file that is gone
  renamedShed((root) => write(root, 'web/mending/old.js', 'export function neverUsedAnywhere() { return 0; }\n'), (root) => {
    fs.rmSync(path.join(root, 'web/repairs/old.js'));
    append(root, 'web/loans/page.js', `import { form } from '../repairs/form.js';\n`);
  }, (d) => {
    assert.equal(d.altitude, 'domain');
    assert.deepEqual(d.links.domain.added, [{ from: 'loans', to: 'repairs', kind: 'import' }]);
    assert.deepEqual(d.files.removed, [{ path: 'web/mending/old.js', node: 'unassigned' }]);
    assert.match(d.warnings.join('\n'), /do not cover 3 files of the base, and 2 of them count/);
  });
});

test('a base without a map: a part that owns code now and owned none then is added, and marked as inferred', () => {
  const more = (root) => {
    write(root, 'server/club/members.js', 'export const members = ["a neighbour", "another one"];\n');
    setArch(root, (a) => a.nodes.push({ id: 'club', parent: 'shed', label: 'Club', kind: 'feature', summary: 'Members.' }, { id: 'club.list', parent: 'club', label: 'Member list', lane: 'server', summary: 'Who is in.', paths: ['server/club/**'] }));
  };
  const d = deltaOf(more, { mapped: false });
  assert.equal(d.altitude, 'domain');
  assert.deepEqual(d.nodes.added.map((n) => [n.id, n.inferred]), [['club', true], ['club.list', true]]);
  assert.deepEqual(d.why, ['New domain: Club', 'Inferred, because the base has no committed map: Club, Member list are new, with code now and none at the base']);
  // with a map at the base nothing is inferred
  const known = deltaOf(more);
  assert.deepEqual([known.altitude, known.nodes.added.map((n) => n.inferred), known.why], ['domain', [undefined, undefined], ['New domain: Club']]);
  // a part that owns no code at either side is not taken for new
  const empty = deltaOf((root) => setArch(root, (a) => a.nodes.push({ id: 'club', parent: 'shed', label: 'Club', kind: 'feature', summary: 'Members.' })), { mapped: false });
  assert.deepEqual([empty.altitude, empty.nodes.added], ['none', []]);
});

test('inferBase changes neither graph, and leaves an outside service alone', () => {
  const nodes = [{ id: 's', parent: null, label: 'S', kind: 'service' }, { id: 'd', parent: 's', label: 'D', kind: 'service' }, { id: 'x', parent: 'd', label: 'X', kind: 'external' }];
  const then = { nodes, files: [{ p: 'a.js', n: 's', h: '1' }], links: [] }, now = { nodes, files: [{ p: 'a.js', n: 's', h: '1' }, { p: 'd/b.js', n: 'd', h: '2' }], links: [] };
  const was = structuredClone([then, now]);
  const r = inferBase(then, now, null);
  assert.deepEqual([[...r.parts], r.graph.nodes.map((n) => n.id), r.uncovered, r.renamed], [['d'], ['s', 'x'], 0, 0]);
  assert.deepEqual([then, now], was);
});

test('names of files that the other side does not have stop neither build', () => {
  const name = (a, file) => {
    a.edges = [{ from: file, to: 'repairs.bench', kind: 'call' }, { from: 'web/loans/page.js', to: 'loans.ledger', kind: 'http' }];
    a.flows = [{ id: 'f', title: 'Lend', steps: [{ node: file }, { node: 'loans' }] }];
    a.tour = [{ node: file, title: 'Here', note: 'Look.' }];
    a.annotations = [{ path: file, note: 'Mind this.' }];
  };
  // today's architecture on old code, which has no such file
  const current = deltaOf((root) => { write(root, 'server/loans/desk.js', 'export const desk = 1;\n'); setArch(root, (a) => name(a, 'server/loans/desk.js')); }, { mapped: false });
  assert.equal(current.arch, 'current');
  assert.deepEqual(current.links.module.added, [{ from: 'loans.ledger', to: 'repairs.bench', kind: 'call' }], 'the edge both sides can draw is not new');
  // a committed architecture that names a file its own commit doesn't have
  const root = shed();
  try {
    setArch(root, (a) => name(a, 'server/loans/lost.js'));
    commitAll(root, 'Name a lost file');
    writeJson(archFile(root), ARCH);
    const r = delta(root, '--no-build', '--base', 'HEAD');
    assert.equal(r.code, 0, r.json.report);
    assert.equal(r.json.delta.arch, 'base');
    assert.deepEqual(r.json.delta.links.module.removed, [{ from: 'loans.pages', to: 'loans.ledger', kind: 'http' }]);
  } finally { cleanup(root); }
});

test('the default base is where the branch left the default branch; --base takes any commit', () => {
  const root = shed();
  try {
    const first = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', '-b', 'work');
    append(root, 'server/loans/fines.js', '// one\n');
    const second = commitAll(root, 'One');
    append(root, 'server/repairs/bench.js', '// two\n');
    assert.deepEqual(resolveBase(root), { ref: 'main', how: 'merge-base', commit: first });
    assert.deepEqual(resolveBase(root, 'HEAD'), { ref: 'HEAD', how: 'given', commit: second });
    const dir = path.join(root, 'floorplan');
    assert.deepEqual(changedFiles(root, first, dir).edited, ['server/loans/fines.js', 'server/repairs/bench.js']);
    assert.deepEqual(changedFiles(root, second, dir).edited, ['server/repairs/bench.js']);
    git(root, 'branch', '-q', '-m', 'main', 'trunk');
    assert.deepEqual(resolveBase(root), { ref: 'HEAD', how: 'head', commit: second });
    assert.match(resolveBase(root, 'nowhere').error, /knows no commit called "nowhere"/);
    assert.match(resolveBase(root, '--output=x').error, /starts with "-"/);
  } finally { cleanup(root); }
  assert.equal(refProblem('v1.0'), null);
  for (const bad of ['', ' ', '-n', 'a\nb', true]) assert.ok(refProblem(bad), String(bad));
});

test('a base given as a commit hash is named once', () => {
  const root = shed();
  try {
    const commit = git(root, 'rev-parse', 'HEAD'), short = commit.slice(0, 7);
    append(root, 'server/loans/fines.js', 'export const fee = 1;\n');
    for (const [ref, said] of [[short, short], [commit, short], ['main', `main (${short})`]]) {
      const r = delta(root, '--base', ref);
      const line = r.json.report.split('\n')[0];
      assert.ok(line.startsWith('DELTA  altitude ') && line.endsWith(` since ${said}`), line);
      assert.equal(readGraph(root).recent.tasks.at(-1).title, `Changes since ${said}`);
    }
  } finally { cleanup(root); }
});

test('more unresolved imports at the base than now is said in the delta', () => {
  const d = deltaOf((root) => {
    append(root, 'web/loans/page.js', `import { lost } from './lost.js';\n`);
    commitAll(root, 'Import a file that is not there');
    write(root, 'web/loans/lost.js', 'export const lost = 1;\n');
  }, {}, '--base', 'HEAD');
  assert.deepEqual(d.unresolved, { base: 1, head: 0 });
  assert.match(d.warnings.join('\n'), /1 imports could not be followed at the base, and 0 now/);
});

// ---------- what it refuses, and what it leaves behind ----------
test('clear errors: no lanes, a folder inside a repo, no repo, a bad base', () => {
  const root = shed();
  try {
    const fails = (r, re) => { assert.equal(r.code, 1); assert.equal(r.json.ok, false); assert.match(r.json.errors[0], re); assert.deepEqual(r.left, []); };
    fails(delta(root, '--base', 'nowhere'), /knows no commit called "nowhere"/);
    fails(delta(root, '--base=--all'), /starts with "-"/);
    fails(delta(root, '--base'), /--base needs/);
    writeJson(path.join(root, 'server', 'floorplan', 'architecture.json'), ARCH);
    fails(delta(path.join(root, 'server')), /top folder of a git repo/);
    setArch(root, (a) => { delete a.lanes; a.nodes = [{ id: 'all', label: 'All', kind: 'service', paths: ['**'] }]; });
    fails(delta(root), /declares no "lanes"/);
  } finally { cleanup(root); }
  const loose = makeProject(FILES, { arch: ARCH });
  try { const r = delta(loose); assert.equal(r.code, 1); assert.match(r.json.errors[0], /git can't read one here/); } finally { cleanup(loose); }
});

test('a base that can\'t be mapped is an error that leaves no worktree and no temp folder', () => {
  const root = shed();
  try {
    setArch(root, (a) => { a.nodes[2].lane = 'attic'; });
    commitAll(root, 'Break the map');
    writeJson(archFile(root), ARCH);
    const r = delta(root, '--base', 'HEAD');
    assert.equal(r.code, 1);
    assert.match(r.json.errors[0], /Mapping the base failed:\n.*lane \"attic\" must be one of/s);
    assert.deepEqual(r.left, []);
    assert.equal(worktrees(root), 1);
    assert.equal(fs.existsSync(path.join(root, 'floorplan', '.cache', 'delta.json')), false);
  } finally { cleanup(root); }
});

test('stopped halfway, it still removes its worktree and temp folder', { skip: process.platform === 'win32' && 'no signals to catch' }, async () => {
  const root = shed();
  const tmp = newTmp();
  try {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const child = spawn(process.execPath, [path.join(SKILL, 'scripts', 'delta.mjs'), root], { stdio: 'ignore', env: envWith(tmp) });
      const ended = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
      const until = Date.now() + 20000;
      // the scan's folder appears once the worktree is there
      while (!fs.readdirSync(tmp).some((d) => fs.existsSync(path.join(tmp, d, 'tree', 'package.json')))) {
        assert.ok(Date.now() < until && child.exitCode === null, 'the worktree appeared');
        await new Promise((r) => setTimeout(r, 5));
      }
      child.kill(signal);
      assert.equal(await ended, signal === 'SIGINT' ? 130 : 143);
      assert.deepEqual(fs.readdirSync(tmp), []);
      assert.equal(worktrees(root), 1);
    }
  } finally { cleanup(root); cleanup(tmp); }
});

test('the project\'s hooks do not run for the checkout', { skip: process.platform === 'win32' && 'a shell script' }, () => {
  const root = shed();
  try {
    const hooks = path.join(root, '.git', 'some-hooks'), mark = path.join(root, '.git', 'hook-ran');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    git(root, 'config', 'core.hooksPath', hooks);
    assert.equal(delta(root, '--no-build').code, 0);
    assert.equal(fs.existsSync(mark), false);
  } finally { cleanup(root); }
});

test('build.mjs --graph-only writes graph.json and nothing else', () => {
  const root = shed();
  const out = newTmp();
  try {
    run('scan.mjs', root, '--out', path.join(out, '.cache', 'scan.json'));
    const before = git(root, 'status', '--porcelain', '--ignored');
    const r = JSON.parse(run('build.mjs', '--graph-only', root, '--out', out, '--arch', archFile(root), '--json'));
    assert.equal(r.ok, true);
    assert.deepEqual(fs.readdirSync(out).sort(), ['.cache', 'graph.json']);
    assert.equal(git(root, 'status', '--porcelain', '--ignored'), before);
    const g = readJson(path.join(out, 'graph.json'));
    assert.equal(g.testLinks.length, 1);
    assert.ok(!g.links.some((l) => /\.test\.js$/.test(l.a)));
    assert.equal(g.health, undefined);
  } finally { cleanup(root); cleanup(out); }
});

// ---------- on the map ----------
test('a fresh delta is drawn as recent work next to the user\'s own; a stale one is not', () => {
  const root = shed();
  try {
    scanAndBuild(root);
    writeJson(path.join(root, 'floorplan', 'recent-work.json'), { updatedAt: '2020-01-01T00:00:00.000Z', tasks: [{ title: 'Mend the bench', request: 'Please mend it', summary: 'Done', items: [{ ref: 'server/repairs/bench.js', change: 'changed', note: 'Mended' }] }] });
    append(root, 'shared/clock.js', 'export function sleep() {}\n');
    append(root, 'server/loans/ledger.test.js', '// more\n');
    fs.rmSync(path.join(root, 'server/loans/fines.js'));
    const r = delta(root);
    assert.equal(r.code, 0, r.json.report);
    assert.equal(r.json.map, 'refreshed', 'the map was older than the code');
    assert.equal(r.json.drawn, true);

    const check = () => {
      const g = readGraph(root);
      assert.equal(g.delta.altitude, 'module');
      assert.equal(g.delta.fingerprint, undefined);
      assert.equal(g.delta.files.offMap, undefined);
      assert.deepEqual(g.recent.tasks.map((t) => [t.title, t.generated]), [['Mend the bench', undefined], [`Changes since main (${r.json.delta.base.commit.slice(0, 7)})`, 'delta']]);
      assert.equal(g.recent.updatedAt, r.json.delta.at);
      assert.deepEqual(g.recent.items.filter((i) => i.task === 0), [{ id: 'f:server/repairs/bench.js', task: 0, change: 'changed', note: 'Mended' }]);
      assert.deepEqual(g.recent.items.filter((i) => i.task === 1), [
        { id: 'f:shared/clock.js', task: 1, change: 'changed', note: 'Edited. Changed exports: +sleep. Used by Ledger' },
        { id: 'n:loans.ledger', task: 1, change: 'changed', note: '1 file removed: server/loans/fines.js. 1 test file edited' },
      ]);
      const o = query(root, 'overview');
      assert.equal(o.delta.altitude, 'module');
      assert.deepEqual(o.delta.why, r.json.delta.why);
      assert.equal(o.recentWork.length, 2);
    };
    check();
    assert.match(build(root), /DELTA {2}altitude module since main/);
    assert.equal(delta(root).json.map, 'built', 'the map is current, so a build is enough');
    r.json.delta = readJson(path.join(root, 'floorplan', '.cache', 'delta.json'));
    check();

    const stale = (reason) => {
      assert.match(build(root), reason);
      const g = readGraph(root);
      assert.equal(g.delta, undefined);
      assert.deepEqual(g.recent.tasks.map((t) => t.title), ['Mend the bench']);
      assert.equal(query(root, 'overview').delta, undefined);
    };
    // text that doesn't shape the map leaves it fresh
    setArch(root, (a) => { a.nodes[0].summary = 'All of it.'; });
    build(root); check();
    // the shape of the map
    const arch = readJson(archFile(root));
    setArch(root, (a) => { a.nodes.find((n) => n.id === 'repairs').role = 'tooling'; });
    stale(/DELTA {2}! not drawn: architecture\.json has changed/);
    writeJson(archFile(root), arch);
    build(root); check();
    // another file changed, then the same file changed once more (found once the code is scanned again)
    append(root, 'web/repairs/form.js', '// more\n');
    stale(/not drawn: other files have changed/);
    write(root, 'web/repairs/form.js', FILES['web/repairs/form.js']);
    append(root, 'shared/clock.js', '// once more\n');
    run('scan.mjs', root);
    stale(/not drawn: the code on the map is not the code/);
    // the change is committed, which moves the base of a delta made on the default branch
    delta(root, '--no-build');
    run('scan.mjs', root);
    assert.match(build(root), /DELTA {2}altitude module/);
    commitAll(root, 'Add sleep');
    stale(/not drawn: its base main is another commit now/);
    // a delta.json that isn't one
    fs.writeFileSync(path.join(root, 'floorplan', '.cache', 'delta.json'), '{');
    stale(/not drawn: delta\.json can't be read/);
  } finally { cleanup(root); }
});

test('on a branch, committing the change leaves the delta fresh', () => {
  const root = shed();
  try {
    git(root, 'checkout', '-q', '-b', 'work');
    append(root, 'server/loans/fines.js', '// more\n');
    assert.equal(delta(root).json.map, 'built', 'the first build of this copy');
    commitAll(root, 'More');
    run('scan.mjs', root);
    build(root);
    assert.equal(readGraph(root).delta.altitude, 'code');
  } finally { cleanup(root); }
});

test('a map without a delta is built as before, with lanes or without', () => {
  const root = shed();
  try {
    assert.doesNotMatch(scanAndBuild(root), /DELTA/);
    const g = readGraph(root);
    assert.ok(!('delta' in g) && !('recent' in g));
    assert.ok(!('delta' in query(root, 'overview')));
  } finally { cleanup(root); }
});

test('a shared copy without recent work carries no delta', () => {
  const root = shed();
  try {
    append(root, 'server/loans/fines.js', '// more\n');
    assert.equal(delta(root).json.drawn, true);
    const out = path.join(root, 'copy.html');
    const exported = (...args) => { execFileSync(process.execPath, [path.join(root, 'floorplan', 'serve.mjs'), '--export', out, ...args], { stdio: 'pipe' }); return fs.readFileSync(out, 'utf8'); };
    assert.doesNotMatch(exported(), /floorplan\/delta@1/);
    assert.match(exported('--include', 'recent'), /floorplan\/delta@1/);
  } finally { cleanup(root); }
});

// ---------- the pure parts ----------
test('compareMaps: works on two graphs alone, and compares levels when the base declares no lanes', () => {
  const node = (id, parent, extra = {}) => ({ id, parent, label: id.toUpperCase(), kind: 'service', ...extra });
  const g = (nodes, files, links = [], lanes = [{ id: 'l' }]) => ({ meta: lanes ? { model: { lanes } } : {}, nodes, files, links });
  const nodes = [node('s', null), node('d', 's'), node('m', 'd', { lane: 'l' }), node('k', 'd', { lane: 'l' }), { id: 'unassigned', parent: null, label: 'Unassigned', kind: 'misc' }];
  const base = g(nodes, [{ p: 'a', n: 'm', h: '1' }, { p: 'b', n: 'unassigned', h: '2' }]);
  assert.deepEqual(ALTITUDES, ['system', 'domain', 'module', 'code', 'none']);
  assert.equal(compareMaps(base, base).altitude, 'none');
  const edited = compareMaps(base, g(nodes, [{ p: 'a', n: 'm', h: '9' }, { p: 'b', n: 'unassigned', h: '2' }]));
  assert.equal(edited.altitude, 'code');
  assert.deepEqual(paths(edited.files.edited), ['a']);
  // git says the file is the same: a line-end change on checkout is no edit
  assert.equal(compareMaps(base, g(nodes, [{ p: 'a', n: 'm', h: '9' }, { p: 'b', n: 'unassigned', h: '2' }]), { changes: { added: [], removed: [], edited: [], renamed: [] } }).altitude, 'none');
  const bare = compareMaps(g(nodes.map(({ lane, ...n }) => n), base.files, [], null), base);
  assert.equal(bare.altitude, 'system');
  assert.deepEqual(bare.nodes.changed, []);
  assert.match(bare.warnings[0], /declares no lanes/);
  // a changed role of a module sets no altitude, and is not hidden either
  const role = compareMaps(base, g(nodes.map((n) => (n.id === 'm' ? { ...n, role: 'shared' } : n)), base.files));
  assert.equal(role.altitude, 'none');
  assert.deepEqual(role.why, ['M changed role, which sets no altitude']);
  // a default export keeps its name for whoever imports it
  const sym = (name, d) => [name, 'function', 1, d, ''];
  const users = [{ a: 'f:u', b: 'f:a', k: 'import' }];
  const exp = (s) => g(nodes, [{ p: 'a', n: 'm', h: s[0], s: [s] }, { p: 'u', n: 'k', h: '3' }], users);
  assert.deepEqual(compareMaps(exp(sym('One', 1)), exp(sym('Two', 1))).interfaces, []);
  assert.deepEqual(compareMaps(exp(sym('One', 0)), exp(sym('Two', 0))).interfaces, [{ path: 'a', node: 'm', added: ['Two'], removed: ['One'], usedBy: ['k'] }]);
});

test('withDeltaTask and deltaTask: nothing to add changes nothing', () => {
  const rw = { updatedAt: '2030-01-01T00:00:00.000Z', tasks: [{ title: 'Mine' }] };
  assert.equal(withDeltaTask(rw, { task: null }), rw);
  assert.equal(withDeltaTask(null, { task: null }), null);
  const both = withDeltaTask(rw, { task: { title: 'Delta' }, at: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(both, { updatedAt: rw.updatedAt, tasks: [{ title: 'Mine' }, { title: 'Delta' }] });
  assert.equal(rw.tasks.length, 1);
  assert.deepEqual(withDeltaTask({ tasks: 'x' }, { task: {}, at: '' }), { tasks: 'x' });
  assert.equal(deltaTask({ altitude: 'none' }, () => ''), null);
  assert.equal(deltaTask(null, () => ''), null);
});

test('comparableArch leaves the original alone and keeps the edges both ends of which are there', () => {
  const arch = { flows: [1], ignore: ['old/**'], nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'file:x.js' }, { from: 'a', to: 'old/y.js' }, { from: 'a', to: 'doc.md' }, { from: 'gone', to: 'a' }] };
  const was = structuredClone(arch);
  const out = comparableArch(arch, { files: [{ path: 'x.js', category: 'code' }, { path: 'old/y.js', category: 'code' }, { path: 'doc.md', category: 'docs' }] });
  assert.deepEqual(out.edges, [{ from: 'a', to: 'file:x.js' }]);
  assert.equal(out.flows, undefined);
  assert.deepEqual(arch, was);
});
