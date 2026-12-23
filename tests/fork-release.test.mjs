// fp2 (fork): the fork carries its own version, <upstream version>-es.<N>, because hosts detect an update by comparing
// version strings. Hosts install straight from this repo, so its layout has to work as a Claude Code marketplace and as
// a Pi package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, readJson } from './helpers.mjs';

const { version } = readJson(path.join(REPO, '.claude-plugin', 'plugin.json'));

test('the plugin version is an upstream version with the fork suffix', () => {
  assert.match(version, /^\d+\.\d+\.\d+-es\.[1-9]\d*$/, 'after a merge from upstream, add -es.1 to the new version (see FORK.md)');
});

test("the version is built on upstream's latest release in the changelog", () => {
  // the newest heading, not any heading: after a merge that kept the fork's old version, the old entry is still there
  const latest = /^## (\d+\.\d+\.\d+) \(/m.exec(fs.readFileSync(path.join(REPO, 'CHANGELOG.md'), 'utf8'))?.[1];
  assert.ok(latest, 'CHANGELOG.md has a release heading');
  assert.equal(version.replace(/-es\.\d+$/, ''), latest);
});

test('the Codex manifest carries the same version', () => {
  assert.equal(readJson(path.join(REPO, '.codex-plugin', 'plugin.json')).version, version);
});

test('the repo is a Pi package with no manifest: Pi finds the skill in the top-level skills folder', () => {
  assert.ok(fs.existsSync(path.join(REPO, 'skills', 'floorplan', 'SKILL.md')));
  assert.ok(!Object.hasOwn(readJson(path.join(REPO, 'package.json')), 'pi'), 'a "pi" key in package.json would replace the discovery of skills/');
});

test('the marketplace lists floorplan from the root of this repo', () => {
  const entry = readJson(path.join(REPO, '.claude-plugin', 'marketplace.json')).plugins.find((p) => p.name === 'floorplan');
  assert.ok(entry, 'marketplace.json lists floorplan');
  assert.equal(typeof entry.source, 'string');
  assert.equal(path.resolve(REPO, entry.source), path.resolve(REPO));
  assert.equal(entry.version, undefined, 'the version lives in plugin.json only');
});
