#!/usr/bin/env node
// floorplan delta (fp2): what a code change does to the map. Maps the code at a base commit, maps the code as it
// is now, compares the two, and writes floorplan/.cache/delta.json. Then it updates the map, which draws the
// change as recent work (lib/delta.mjs says when a delta is fresh enough to be drawn).
//
// usage: node delta.mjs [root] [--base <ref>] [--plan <slug>] [--no-build] [--json] [--unattended]
//
// --base      the commit to compare with. Left out: where this branch left the default branch, so commits and
//             uncommitted work both count; on the default branch itself, what isn't pushed or committed.
// --plan      a change plan (floorplan/plans/<slug>.json) to compare with: what the change did that the plan does
//             not say ("unplanned"), and what the plan says that is not done ("untouched").
// --no-build  only write delta.json. The next build draws it while it is fresh.
// --json      prints one JSON object (floorplan/delta-result@1).
//
// The base is checked out in a git worktree in the system's temp folder, and both maps are made there, so nothing
// in the project changes but its map folder. The worktree and the folder are removed when the script ends, also
// when it fails or is stopped (Ctrl+C, SIGTERM, SIGHUP).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, mapDir, gitRun, gitInfo, keepOutOfGit, startScript, unattendedMode, printJson, readJsonFile } from './lib/common.mjs';
import { modelOn } from './lib/model.mjs';
import { outsideMap } from './lib/tracked.mjs';
import { readPlans, resolvePlan, comparePlan, planRef } from './lib/plans.mjs';
import { scannedNames } from './lib/graph-leaves.mjs';
import { DELTA_SCHEMA, deltaFile, compareMaps, resolveBase, changedFiles, inferBase, comparableArch, fingerprint, baseName } from './lib/delta.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
unattendedMode(args);
const root = path.resolve(args._[0] || '.');
// started from a git hook, these would point git at another checkout than the folder it is asked about
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete process.env[k];

/** A problem to report in one line, not a crash. */
class Stop extends Error {}

// ---------- the temp folder and its worktree ----------
let tmp = null, tree = null;
const running = new Set();
function cleanUp() {
  for (const child of running) child.kill('SIGKILL');
  running.clear();
  // --force twice also removes one that git was still setting up
  const drop = () => gitRun(root, ['worktree', 'remove', '--force', '--force', tree]).error;
  const failed = tree && drop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  if (failed) drop(); // with its folder gone, git lets go of the entry
  tmp = tree = null;
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { cleanUp(); process.exit(code); });

/** Runs one of the skill's scripts with --json and returns its result, or stops with what it said. */
async function script(name, what, ...rest) {
  const { child, done } = startScript(path.join(HERE, name), [...rest, '--json']);
  running.add(child);
  const r = await done;
  running.delete(child);
  if (r.ok && r.result && r.result.ok !== false) return r.result;
  const said = r.result?.errors?.length ? r.result.errors : [r.err.trim() || `${name} ended with ${r.code}`];
  throw new Stop(`${what} failed:\n${said.map((e) => `  - ${e}`).join('\n')}`);
}

/** Scans `from` and builds its graph in a temp folder, with nothing written next to the code. */
async function graphOf(from, arch, name) {
  const out = path.join(tmp, name), scanFile = path.join(out, '.cache', 'scan.json'), archFile = path.join(out, 'architecture.json');
  const scanned = await script('scan.mjs', `Scanning ${name}`, from, '--out', scanFile);
  const scan = readJsonFile(scanFile);
  fs.writeFileSync(archFile, JSON.stringify(comparableArch(arch, scan)));
  await script('build.mjs', `Mapping ${name}`, from, '--out', out, '--arch', archFile, '--scan', scanFile, '--graph-only');
  const graph = readJsonFile(path.join(out, 'graph.json')), byPath = new Map(scan.files.map((f) => [f.path, f]));
  // for compareMaps: it doesn't take a tiny file for a moved one, and falls back on names where the parser had a gap
  for (const f of graph.files) { const s = byPath.get(f.p); f.bytes = s.bytes; f.names = scannedNames(s); }
  return { scan, graph, unresolved: scanned.counts.unresolvedImports };
}

/** The plan --plan names, or a stop that says which there are. */
function findPlan(dir, slug) {
  if (slug === true) throw new Stop('--plan needs the name of a change plan: the file name in floorplan/plans/, without .json');
  const { plans, warnings } = readPlans(dir);
  const plan = plans.find((p) => p.id === String(slug));
  if (plan) return plan;
  const problems = warnings.filter((w) => w.startsWith(`plans/${slug}.json `));
  throw new Stop(problems[0] || `There is no change plan "${slug}" in floorplan/plans/. ${plans.length ? `There is: ${plans.map((p) => p.id).join(', ')}` : 'There are none'}.`);
}

async function makeDelta(dir) {
  const archFile = path.join(dir, 'architecture.json');
  if (!fs.existsSync(archFile)) throw new Stop('No map here (floorplan/architecture.json). Make the map first.');
  const isBlueprint = () => { try { return !!readJsonFile(path.join(dir, 'graph.json')).meta?.blueprint; } catch { return fs.existsSync(path.join(dir, 'plan.json')) && !fs.existsSync(path.join(dir, 'graph.json')); } };
  if (isBlueprint()) throw new Stop('This map is a blueprint, so there is no code to compare yet.');
  let arch;
  try { arch = readJsonFile(archFile); } catch (e) { throw new Stop(`architecture.json is not valid JSON: ${e.message}`); }
  if (!modelOn(arch)) throw new Stop('A delta needs the levels of a map with lanes, and architecture.json declares no "lanes". Add them first (references/schema.md).');

  const plan = args.plan === undefined ? null : findPlan(dir, args.plan);

  const top = gitRun(root, ['rev-parse', '--show-toplevel']);
  if (top.out === null) throw new Stop(`A delta compares two states of one git repo, and git can't read one here: ${top.error}`);
  if (fs.realpathSync(top.out) !== fs.realpathSync(root)) throw new Stop(`A delta needs the top folder of a git repo as its root. This folder is inside ${top.out}.`);
  if (args.base === true) throw new Stop('--base needs a commit, branch or tag');
  const base = resolveBase(root, args.base ?? null);
  if (base.error) throw new Stop(base.error);

  tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'floorplan-delta-'));
  tree = path.join(tmp, 'tree');
  // no hooks run for this checkout, and Git LFS downloads nothing for it
  const quiet = ['-c', `core.hooksPath=${path.join(tmp, 'no-hooks')}`, '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false'];
  const added = gitRun(root, [...quiet, 'worktree', 'add', '--detach', tree, base.commit]);
  if (added.out === null) throw new Stop(`git could not check out ${base.ref}: ${added.error}`);

  // the base's own architecture.json when it was committed there, else today's
  const oldArch = path.join(tree, path.relative(root, dir), 'architecture.json');
  let baseArch = arch, source = 'current';
  if (fs.existsSync(oldArch)) {
    source = 'base';
    try { baseArch = readJsonFile(oldArch); } catch (e) { throw new Stop(`architecture.json at ${base.ref} is not valid JSON: ${e.message}`); }
  }
  const changes = changedFiles(root, base.commit, dir);
  const [then, now] = await Promise.all([graphOf(tree, baseArch, 'the base'), graphOf(root, arch, 'the code now')]);
  const guess = source === 'current' ? inferBase(then.graph, now.graph, changes) : null;
  if (guess) then.graph = guess.graph;
  const { warnings, altitude, why, ...rest } = compareMaps(then.graph, now.graph, { changes, inferred: guess?.parts });
  if (guess) {
    const { uncovered: n, renamed } = guess;
    const missed = n ? ` Today's globs do not cover ${n} ${n === 1 ? 'file' : 'files'} of the base${renamed ? `, and ${renamed} of them ${renamed === 1 ? 'counts' : 'count'} as in the part that owns the renamed file now` : ''}.` : '';
    warnings.push(`${base.ref} has no committed architecture.json, so today's was used for both sides.${missed} A lane that is new since then does not show as new, and a part does only when it owns code now and owned none at the base.`);
  }
  if (then.unresolved > now.unresolved) warnings.push(`${then.unresolved} imports could not be followed at the base, and ${now.unresolved} now. The base is mapped without node_modules and other untracked files, so some links may look new that are not.`);
  let compared = {};
  if (plan) {
    const r = resolvePlan(plan, now.graph, { delta: rest });
    warnings.push(...r.warnings);
    compared = { plan: planRef(r.plan, plan), ...comparePlan(r.plan, rest, then.graph, now.graph) };
  }
  const { head, branch } = gitInfo(root);
  const delta = {
    schema: DELTA_SCHEMA, at: new Date().toISOString(), base,
    head: { commit: head, branch: branch === 'HEAD' ? null : branch, uncommitted: !!gitRun(root, ['--no-optional-locks', 'status', '--porcelain', ...outsideMap(root, dir)]).out },
    arch: source, altitude, why, warnings, ...rest, ...compared,
    unresolved: { base: then.unresolved, head: now.unresolved },
    fingerprint: fingerprint({ scan: now.scan, arch, changes }),
  };
  keepOutOfGit(dir);
  fs.mkdirSync(path.dirname(deltaFile(dir)), { recursive: true });
  fs.writeFileSync(deltaFile(dir), JSON.stringify(delta, null, 2) + '\n');
  return delta;
}

/**
 * Brings the map up to date so it draws the delta. When the map was built from this very code, a build is enough.
 * When it is older, refresh.mjs does it, because it compares with the last map to carry descriptions over and to
 * flag the ones to review; a plain scan and build would lose that comparison.
 */
async function updateMap(dir, delta) {
  const read = (f) => { try { return readJsonFile(path.join(dir, f)); } catch { return null; } };
  const graph = read('graph.json'), scan = read(path.join('.cache', 'scan.json'));
  const current = scan && graph?.meta?.scanAt === scan.generatedAt
    && fingerprint({ scan, arch: {}, changes: null }).code === delta.fingerprint.code;
  if (graph && !current) { await script('refresh.mjs', 'Refreshing the map', root); return 'refreshed'; }
  if (!graph) await script('scan.mjs', 'Scanning the code', root);
  await script('build.mjs', 'Building the map', root);
  return 'built';
}

const SCHEMA = 'floorplan/delta-result@1';
let delta = null, map = 'left', error = null, drawn = false;
const dir = mapDir(root);
try {
  delta = await makeDelta(dir);
  cleanUp();
  if (!args['no-build']) {
    map = await updateMap(dir, delta);
    drawn = readJsonFile(path.join(dir, 'graph.json')).delta?.at === delta.at;
  }
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  error = e.message;
} finally { cleanUp(); }

const report = [];
if (delta) {
  const n = (list) => `+${list.added.length} −${list.removed.length} · ${list.edited.length} edited · ${list.moved.length} moved · ${list.renamed.length} renamed`;
  const l = (level) => `${level} +${delta.links[level].added.length} −${delta.links[level].removed.length}`;
  report.push(`DELTA  altitude ${delta.altitude} since ${baseName(delta.base)}`);
  for (const w of delta.why) report.push(`  ${w}`);
  report.push(`  parts   +${delta.nodes.added.length} −${delta.nodes.removed.length} · ${delta.nodes.changed.length} changed`);
  report.push(`  links   ${['system', 'domain', 'module'].map(l).join(' · ')}`);
  report.push(`  files   ${n(delta.files)}${delta.files.offMap.length ? ` · ${delta.files.offMap.length} not on the map` : ''}`);
  report.push(`  tests   ${n(delta.tests)}`);
  if (delta.plan) {
    report.push(`PLAN  ${delta.plan.id}: ${delta.plan.landed} of ${delta.plan.ops} ops landed · planned altitude ${delta.plan.altitude}`);
    const list = (title, entries) => { report.push(`  ${title}: ${entries.length || 'nothing'}`); for (const e of entries.slice(0, 20)) report.push(`    ${e.text}`); if (entries.length > 20) report.push(`    … and ${entries.length - 20} more in delta.json`); };
    list('unplanned (done, and not in the plan)', delta.unplanned);
    list('untouched (in the plan, and not done)', delta.untouched);
  }
  for (const w of delta.warnings) report.push(`  ! ${w}`);
  report.push('✓ wrote floorplan/.cache/delta.json');
  if (map !== 'left') report.push(drawn ? `✓ ${map} the map, with the change drawn on it` : `! ${map} the map, but the code changed meanwhile, so the change is not drawn. Run delta.mjs again.`);
  else if (!error) report.push('  The next build draws it, as long as the code stays the same.');
}
if (error) report.push(`✗ ${error}`);
if (args.json) await printJson({ schema: SCHEMA, ok: !error, errors: error ? [error] : [], file: delta ? 'floorplan/.cache/delta.json' : null, map, drawn, delta, report: report.join('\n') });
else console[error ? 'error' : 'log'](report.join('\n'));
if (error) process.exitCode = 1;
