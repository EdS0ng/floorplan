#!/usr/bin/env node
// floorplan calls (fp2): adds call links to a map with lanes: which function, method or class each declaration uses.
// Has scip-typescript read the TypeScript projects of the codebase, writes floorplan/.cache/calls.json, and builds
// the map, which draws the links that still hold (lib/graph-calls.mjs).
//
// usage: node calls.mjs [root] [--timeout <seconds>] [--no-build] [--json] [--unattended]
//                       [--out <dir>] [--arch <file>] [--scan <file>]   (as for build.mjs)
//
// --timeout   how long the indexer may take, 600 seconds when left out.
// --no-build  only write calls.json. The next build reads it.
// --json      prints one JSON object (floorplan/calls-result@1).
//
// scip-typescript is not part of floorplan, and nothing here downloads or installs it. It is run only when it is
// already in the project's node_modules/.bin or on PATH. A project that keeps its node_modules in git doesn't get its
// copy run: that would run a program because a repo was cloned. Without an indexer there are no call links, and the
// rest of the map is the same.
//
// Exits 0 when call links were made and when there is nothing to make them with or from, and 1 when something
// failed. Then the calls.json from before stays as it was.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileGlob, git, globProblem, isMapDir, keepOutOfGit, mapDir, parseArgs, printJson, readJsonFile, startProgram, startScript, toPosix, unattendedMode } from './lib/common.mjs';
import { modelOn } from './lib/model.mjs';
import { maskSecrets } from './lib/health.mjs';
import { LEAVES_VERSION, addLeaves, hash } from './lib/leaves.mjs';
import { CALLS_SCHEMA, callsFile, isTypeScript, mapCalls } from './lib/graph-calls.mjs';
import { MAX_INDEX_BYTES, ScipError, readIndex } from './lib/scip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
unattendedMode(args);
const root = path.resolve(args._[0] || '.');
const INDEXER = 'scip-typescript';
const INSTALL = 'npm install -g @sourcegraph/scip-typescript@0.6.2';

/** A problem to report in one line, not a crash. */
class Stop extends Error {}
/** There is nothing to make call links with or from. That is no failure. */
class Off extends Error { constructor(why, message) { super(message); this.why = why; } }

// ---------- the indexer ----------
const isInside = (dir, p) => { const r = path.relative(dir, p); return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)); };

/** Whether git keeps this file of the project, or anything in the project's own node_modules. */
function isCommitted(file) {
  const real = fs.realpathSync(root);
  const paths = ['node_modules', ...[file, fs.realpathSync(file)].flatMap((p) => [root, real].filter((r) => isInside(r, p)).map((r) => path.relative(r, p)))];
  return !!git(root, ['--literal-pathspecs', 'ls-files', '--', ...new Set(paths)]);
}

/** How to start the indexer: { program, args }, or null when it isn't installed. `refused` is one that isn't run. */
function findIndexer() {
  const win = process.platform === 'win32', names = win ? [`${INDEXER}.exe`, `${INDEXER}.cmd`] : [INDEXER];
  // only full paths: a relative one in PATH depends on the folder this was started from
  const dirs = [path.join(root, 'node_modules', '.bin'), ...(process.env.PATH || '').split(path.delimiter).filter((d) => path.isAbsolute(d))];
  let refused = null;
  for (const file of dirs.flatMap((d) => names.map((n) => path.join(d, n)))) {
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      if ((isInside(root, file) || isInside(fs.realpathSync(root), fs.realpathSync(file))) && isCommitted(file)) { refused ??= file; continue; }
    } catch { continue; }
    if (!file.endsWith('.cmd')) return { program: file, args: [], refused: null };
    // npm's .cmd file can't be started without a shell, so Node runs the script it stands for
    const main = [path.join(path.dirname(file), '..'), path.join(path.dirname(file), 'node_modules')].map((d) => path.join(d, '@sourcegraph', INDEXER, 'dist', 'src', 'main.js')).find((f) => fs.existsSync(f));
    if (main) return { program: process.execPath, args: [main], refused: null };
  }
  return { program: null, refused };
}

/** The last lines a failed program printed, fit to show: no control characters, no secrets, not too long. */
function lastLines({ err, out }) {
  const lines = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).map((l) => maskSecrets(l.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trimEnd()).slice(0, 300)).filter((l) => l.trim());
  const list = lines(err);
  return (list.length ? list : lines(out)).slice(-8); // some errors are only on stdout
}

const running = new Set();
let temp = null; // the index while it is being written
function cleanUp() {
  for (const p of running) p.stop();
  running.clear();
  if (temp) fs.rmSync(temp, { force: true });
  temp = null;
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { cleanUp(); process.exit(code); });

/** Runs a program to its end. */
async function finish(started) {
  running.add(started);
  const r = await started.done;
  running.delete(started);
  return r;
}

async function makeIndex(dir, indexer, projects, seconds) {
  temp = path.join(dir, '.cache', `index-${process.pid}.scip.tmp`);
  // "./" in front, so no folder name can be taken for an option
  const list = projects.map((p) => (p === '.' ? '.' : `./${p}`));
  let r;
  try { r = await finish(startProgram(indexer.program, [...indexer.args, 'index', '--no-progress-bar', '--output', temp, ...list], { cwd: root, timeout: seconds * 1000, tail: 64 * 1024 })); }
  catch (e) { throw new Stop(`${INDEXER} could not be started: ${e.message}`); }
  if (r.timedOut) throw new Stop(`${INDEXER} was stopped because it took longer than ${seconds} seconds. Give it longer with --timeout <seconds>.`);
  if (!r.ok) throw new Stop([`${INDEXER} failed${r.code === null ? '' : ` with exit code ${r.code}`}. The last it said:`, ...lastLines(r).map((l) => `    ${l}`)].join('\n'));
  try {
    const { size } = fs.statSync(temp);
    if (size > MAX_INDEX_BYTES) throw new ScipError(`the index is ${Math.round(size / 1024 / 1024)} MB, and at most ${MAX_INDEX_BYTES / 1024 / 1024} MB is read`);
    const index = readIndex(fs.readFileSync(temp));
    if (!index.documents.length) throw new ScipError('the index has no files in it');
    return index;
  } catch (e) {
    throw new Stop(`${INDEXER} ended well, but ${e.code === 'ENOENT' ? 'it wrote no index' : e.message}`);
  }
}

// ---------- the files ----------
/** The files on the map, as build.mjs picks them. A pattern that isn't valid is left out here, and the build names it. */
function mappedFiles(arch, scan) {
  const include = Array.isArray(arch.include) ? arch.include : ['code'];
  const ignore = (Array.isArray(arch.ignore) ? arch.ignore : []).filter((g) => !globProblem(g)).map(compileGlob);
  return scan.files.filter((f) => include.includes(f.category) && !ignore.some((g) => g.test(f.path)));
}

/** The project each file is in: the nearest folder above it, inside the root, with a tsconfig.json. Null without one. */
function projectFinder() {
  const known = new Map();
  const find = (dir) => {
    if (!known.has(dir)) {
      let here = false;
      try { here = fs.statSync(path.join(root, dir, 'tsconfig.json')).isFile(); } catch {}
      known.set(dir, here ? dir : dir === '.' ? null : find(path.posix.dirname(dir)));
    }
    return known.get(dir);
  };
  return (file) => find(path.posix.dirname(file));
}

const hashOf = (p) => { try { return hash(fs.readFileSync(path.join(root, p), 'utf8')); } catch { return null; } };

async function makeCalls(dir, archFile, scanFile, seconds) {
  if (!fs.existsSync(archFile)) throw new Stop('No map here (floorplan/architecture.json). Make the map first.');
  if (!fs.existsSync(scanFile)) throw new Stop('No scan here (floorplan/.cache/scan.json). Run refresh.mjs first, or scan.mjs and build.mjs for a new map.');
  let arch;
  try { arch = readJsonFile(archFile); } catch (e) { throw new Stop(`architecture.json is not valid JSON: ${e.message}`); }
  const scan = readJsonFile(scanFile);
  if (scan.blueprint) throw new Off('blueprint', 'this map is a blueprint, so there is no code to read yet.');
  if (!modelOn(arch)) throw new Off('no-lanes', 'they need a map with lanes, and architecture.json declares no "lanes" (references/schema.md).');

  const files = mappedFiles(arch, scan).filter((f) => isTypeScript(f) && f.h);
  if (!files.length) throw new Off('no-typescript', 'they are for TypeScript, and the map has none.');
  const projectOf = projectFinder(), projects = [...new Set(files.map((f) => projectOf(f.path)))].filter((p) => p !== null).sort();
  if (!projects.length) throw new Off('no-tsconfig', 'no TypeScript file on the map has a tsconfig.json in a folder above it.');
  const indexer = findIndexer();
  if (!indexer.program) {
    throw new Off('no-indexer', indexer.refused
      ? `the only ${INDEXER} here is ${toPosix(path.relative(root, indexer.refused))}, and this project keeps its node_modules in git. A program that comes with a repo is not run. Install it yourself, then run this again: ${INSTALL}`
      : `${INDEXER} is not installed. It is looked for in the project's node_modules/.bin and on PATH. To install it: ${INSTALL}`);
  }

  // the text the index is made from: as on disk now, which can be newer than the scan
  const text = new Map(files.map((f) => [f.path, hashOf(f.path)]));
  keepOutOfGit(dir);
  fs.mkdirSync(path.join(dir, '.cache'), { recursive: true });
  const started = performance.now();
  const index = await makeIndex(dir, indexer, projects, seconds);
  const indexed = performance.now();
  const steady = files.filter((f) => text.get(f.path) && hashOf(f.path) === text.get(f.path)); // not edited meanwhile
  const known = scan.leaves?.version === LEAVES_VERSION;
  const read = steady.map((f) => ({ path: f.path, category: f.category, lang: f.lang, h: text.get(f.path), ...(known && f.leaves && f.h === text.get(f.path) ? { leaves: f.leaves } : {}) }));
  await addLeaves(root, read.filter((f) => !f.leaves));
  const { links, seen } = mapCalls(index, new Map(read.filter((f) => f.leaves).map((f) => [f.path, f])), projectOf);
  if (!seen.size) throw new Stop(`${INDEXER} read ${index.documents.length} files, and none of them is on the map.`);

  const covered = files.filter((f) => seen.has(f.path));
  const calls = {
    schema: CALLS_SCHEMA, at: new Date().toISOString(), leaves: LEAVES_VERSION, indexer: { name: index.tool || INDEXER, version: index.version },
    projects, files: covered.map((f) => [f.path, text.get(f.path)]), links,
  };
  const file = callsFile(dir), next = `${file}.tmp`;
  fs.writeFileSync(next, JSON.stringify(calls));
  fs.renameSync(next, file);
  return {
    calls, uncovered: files.filter((f) => !seen.has(f.path)).map((f) => f.path), newer: covered.filter((f) => f.h !== text.get(f.path)).map((f) => f.path),
    ms: { index: Math.round(indexed - started), map: Math.round(performance.now() - indexed) },
  };
}

// ---------- the run ----------
const report = [];
let made = null, off = null, error = null, build = null;
try {
  const dir = args.out ? path.resolve(String(args.out)) : mapDir(root);
  const file = (name, inMap) => (typeof args[name] === 'string' ? path.resolve(args[name]) : path.join(dir, ...inMap));
  const archFile = file('arch', ['architecture.json']), scanFile = file('scan', ['.cache', 'scan.json']);
  const seconds = args.timeout === undefined ? 600 : Number(args.timeout);
  if (args.timeout === true || !(seconds > 0 && seconds <= 86400)) throw new Stop('--timeout needs a number of seconds, up to 86400');
  if (!args.out && !isMapDir(dir)) throw new Stop('No map here (floorplan/architecture.json). Make the map first.');
  made = await makeCalls(dir, archFile, scanFile, seconds);
  const { calls, uncovered, newer } = made;
  report.push(`✓ ${calls.links.length.toLocaleString('en-US')} call links between declarations of ${calls.files.length.toLocaleString('en-US')} files, from ${calls.projects.length} TypeScript project(s), in calls.json`);
  if (uncovered.length && args['no-build']) report.push(`  ! ${uncovered.length} TypeScript file(s) not in the index, because no tsconfig.json covers them: ${uncovered.slice(0, 5).join(', ')}${uncovered.length > 5 ? ` … and ${uncovered.length - 5} more` : ''}`);
  if (newer.length) report.push(`  ! ${newer.length} file(s) changed since the last scan, so their links show after the next refresh.mjs`);
  if (!args['no-build']) {
    const r = await finish(startScript(path.join(HERE, 'build.mjs'), [root, '--out', dir, '--arch', archFile, '--scan', scanFile, '--json', ...(args['no-claude-md'] ? ['--no-claude-md'] : [])]));
    build = r.result;
    if (r.result?.report) report.push(r.result.report);
    if (!r.ok) throw new Stop(`calls.json is written, but the build failed${r.result?.errors ? ' (above)' : `: ${r.err.trim()}`}`);
  }
} catch (e) {
  if (e instanceof Off) { off = e; report.push(`CALLS  call links are off: ${e.message}`); }
  else if (e instanceof Stop) { error = e.message; report.push(`✗ ${error}`); }
  else { // nobody planned for this one. Its message can quote a file, so it goes to stderr only
    console.error(e);
    error = `calls.mjs stopped unexpectedly (${[e?.code, e?.name].find((v) => typeof v === 'string' && /^\w{1,40}$/.test(v)) || 'Error'}); see stderr`;
    report.push(`✗ ${error}`);
  }
} finally { cleanUp(); }

if (args.json) {
  const { calls } = made || {};
  await printJson({
    schema: 'floorplan/calls-result@1', ok: !error, errors: error ? [error] : [], on: !!made, ...(off ? { why: off.why } : {}),
    ...(made ? { file: 'floorplan/.cache/calls.json', indexer: calls.indexer, projects: calls.projects, links: calls.links.length, files: { indexed: calls.files.length, notIndexed: made.uncovered, newerThanScan: made.newer }, ms: made.ms } : {}),
    build, report: report.join('\n'),
  });
} else console[error ? 'error' : 'log'](report.join('\n'));
if (error) process.exitCode = 1;
