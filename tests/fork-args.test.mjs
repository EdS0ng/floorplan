// fp2 (fork): flags that are only on or off. A flag that takes no value must leave the argument after it alone, so
// `refresh.mjs --no-claude-md <folder>` works on that folder and not on the current one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SKILL, lib, makeProject, scanAndBuild, readGraph, cleanup } from './helpers.mjs';

const { parseArgs, SWITCHES } = await lib('common.mjs');
const ON_OFF = ['json', 'unattended', 'graph-only', 'no-build', 'no-claude-md', 'claude-md', 'no-open', 'check', 'artifact', 'all', 'include-worktrees', 'from-code', 'force', 'project-indexer'];
const WITH_VALUE = ['arch', 'scan', 'out', 'agent', 'plan', 'base', 'days', 'max-files', 'max-file-kb', 'port', 'timeout', 'engine', 'model', 'claude', 'codex', 'editor'];

for (const flag of ON_OFF) {
  test(`--${flag} leaves the folder after it to be the root`, () => {
    assert.deepEqual(parseArgs([`--${flag}`, '/work/app']), { _: ['/work/app'], [flag]: true });
    assert.deepEqual(parseArgs(['/work/app', `--${flag}`]), { _: ['/work/app'], [flag]: true });
    assert.deepEqual(parseArgs([`--${flag}=yes`, '/work/app']), { _: ['/work/app'], [flag]: 'yes' }, '--flag=value still works');
  });
}

test('every other flag the scripts read still takes the argument after it', () => {
  for (const flag of WITH_VALUE) assert.deepEqual(parseArgs([`--${flag}`, 'x', '/work/app']), { _: ['/work/app'], [flag]: 'x' }, flag);
});

test('every flag a script reads is in one of the two lists', () => {
  const dir = path.join(SKILL, 'scripts');
  const files = [...fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).map((f) => path.join(dir, f)), path.join(dir, 'lib', 'agent.mjs'), path.join(dir, 'lib', 'common.mjs')];
  const read = new Set();
  // args.name and args['name'], and the list open.mjs hands on to the server
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    if (!/parseArgs|args\.agent/.test(src)) continue;
    for (const m of src.matchAll(/(?<![\w.])args(?:\.([a-z]+)\b(?!\()|\['([a-z-]+)'\])/g)) read.add(m[1] || m[2]);
  }
  for (const known of ['push', 'filter', 'length']) read.delete(known);
  assert.deepEqual([...read].filter((k) => !ON_OFF.includes(k) && !WITH_VALUE.includes(k)), []);
  assert.deepEqual([...SWITCHES].sort(), [...ON_OFF].sort());
});

test('refresh.mjs --no-claude-md <folder> refreshes that folder, not the one it runs in', () => {
  const root = makeProject({ 'src/a.js': 'export const a = 1;\n' }, { arch: { project: { name: 'Seed swap' }, nodes: [{ id: 'app', label: 'App', kind: 'library', paths: ['src/**'] }] } });
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'floorplan-test-'));
  try {
    scanAndBuild(root);
    fs.writeFileSync(path.join(root, 'src', 'b.js'), 'export const b = 1;\n');
    const out = execFileSync(process.execPath, [path.join(SKILL, 'scripts', 'refresh.mjs'), '--no-claude-md', root], { cwd: elsewhere, encoding: 'utf8', stdio: 'pipe' });
    assert.match(out, /files {3}\+1 new/);
    assert.deepEqual(readGraph(root).files.map((f) => f.p), ['src/a.js', 'src/b.js']);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  } finally { cleanup(root); cleanup(elsewhere); }
});
