#!/usr/bin/env node
// floorplan calls (fp2): adds call links to a map with lanes: which function, method or class each declaration uses.
// Has scip-typescript read the TypeScript projects of the codebase, writes floorplan/.cache/calls.json, and builds
// the map, which draws the links that still hold (lib/graph-calls.mjs).
//
// usage: node calls.mjs [root] [--timeout <seconds>] [--force] [--no-build] [--json] [--unattended]
//                       [--project-indexer] [--out <dir>] [--arch <file>] [--scan <file>]   (as for build.mjs)
//
// --timeout          how long the indexer may take, 600 seconds when left out.
// --force            run the indexer although no file changed since the last run, as after installing packages.
// --no-build         only write calls.json. The next build reads it.
// --json             prints one JSON object (floorplan/calls-result@1).
// --project-indexer  use the copy in the project's node_modules/.bin. For a person to pass, never for a tool or an
//                    agent to add: the project decides what that program is. Not with --unattended.
//
// scip-typescript is not part of floorplan, and nothing here downloads or installs it. It is run when it is on PATH.
// A copy that git keeps in the project is never run: that would run a program because a repo was cloned
// (lib/indexer.mjs). Without an indexer there are no call links, and the rest of the map is the same.
//
// Exits 0 when call links were made and when there is nothing to make them with or from, and 1 when something
// failed. Then the calls.json from before stays as it was. When this script is killed outright (SIGKILL), an indexer
// it had started runs on to its end, and the next run removes the file that one leaves behind.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileGlob, globProblem, isMapDir, keepOutOfGit, mapDir, parseArgs, printJson, readJsonFile, toPosix, unattendedMode } from './lib/common.mjs';
import { startProgram, startScript } from './lib/program.mjs';
import { findIndexer } from './lib/indexer.mjs';
import { modelOn } from './lib/model.mjs';
import { maskSecrets } from './lib/health.mjs';
import { LEAVES_VERSION, addLeaves } from './lib/leaves.mjs';
import { CALLS_SCHEMA, callsFile, configHash, hashOf, importsOf, isTypeScript, isUpToDate, mapCalls, readCalls } from './lib/graph-calls.mjs';
import { MAX_INDEX_BYTES, ScipError, readIndex } from './lib/scip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
const unattended = unattendedMode(args);
const root = path.resolve(args._[0] || '.');
const INDEXER = 'scip-typescript';
const INSTALL = 'npm install -g @sourcegraph/scip-typescript@0.6.2';

/** A problem to report in one line, not a crash. */
class Stop extends Error {}
/** There is nothing to make call links with or from. That is no failure. */
class Off extends Error { constructor(why, message) { super(message); this.why = why; } }

// ---------- the indexer ----------
/** The indexer to run, or why there is none, with what a person can do about it. */
function chooseIndexer() {
  const found = findIndexer({ root, name: INDEXER, main: path.join('@sourcegraph', INDEXER, 'dist', 'src', 'main.js'), fromProject: args['project-indexer'] === true });
  if (found.program) return found;
  const own = found.left && toPosix(path.relative(root, found.left)), install = `To install it yourself: ${INSTALL}`;
  throw new Off('no-indexer', !own ? `${INDEXER} is not installed. It is looked for on PATH. ${install}`
    : found.why === 'tracked' ? `the only ${INDEXER} here is ${own}, and git keeps it in the project, or can't say that it doesn't. A program that comes with a repo is not run, also not with --project-indexer. ${install}`
      : `the only ${INDEXER} here is ${own}, in the project itself. The project decides what that program is, so it is run only when a person asks for it with --project-indexer, and never in unattended mode. ${install}`);
}

/**
 * The last lines a program printed, fit to show: no control characters, no secrets, not too long. The frames of a
 * stack trace go first, because the reason is above them.
 */
function lastLines({ err, out }) {
  const lines = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).map((l) => maskSecrets(l.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trimEnd()).slice(0, 300)).filter((l) => l.trim());
  const pick = (list) => { const said = list.filter((l) => !/^\s+at .*(:\d+:\d+\)?|<anonymous>\)?|native\)?)$/.test(l)); return (said.length ? said : list).slice(-8).map((l) => `    ${l}`); };
  const list = lines(err);
  return pick(list.length ? list : lines(out)); // some errors are only on stdout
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

/** Removes the index files of runs that were killed before they could. One that is still being written stays. */
function sweep(dir) {
  let names = [];
  try { names = fs.readdirSync(path.join(dir, '.cache')); } catch {}
  for (const name of names) {
    const pid = Number(/^index-(\d{1,10})\.scip\.tmp$/.exec(name)?.[1]), file = path.join(dir, '.cache', name);
    if (!pid) continue;
    try {
      let alive = true;
      try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; } // signal 0 only asks
      if (!alive || Date.now() - fs.statSync(file).mtimeMs > 86400e3) fs.rmSync(file, { force: true }); // no run takes over a day
    } catch {}
  }
}

/** Has the indexer read `projects`. Returns the index, and what the indexer said: { index, said }. */
async function makeIndex(dir, indexer, projects, seconds) {
  temp = path.join(dir, '.cache', `index-${process.pid}.scip.tmp`);
  // "./" in front, so no folder name can be taken for an option
  const list = projects.map((p) => (p === '.' ? '.' : `./${p}`));
  let r;
  try { r = await finish(startProgram(indexer.program, [...indexer.args, 'index', '--no-progress-bar', '--output', temp, ...list], { cwd: root, timeout: seconds * 1000, tail: 64 * 1024 })); }
  catch (e) { throw new Stop(`${INDEXER} could not be started: ${e.message}`); }
  if (r.timedOut) throw new Stop(`${INDEXER} was stopped because it took longer than ${seconds} seconds. Give it longer with --timeout <seconds>.`);
  if (!r.ok) throw new Stop([`${INDEXER} failed${r.code === null ? '' : ` with exit code ${r.code}`}. The last it said:`, ...lastLines(r)].join('\n'));
  try {
    const { size } = fs.statSync(temp);
    if (size > MAX_INDEX_BYTES) throw new ScipError(`the index is ${Math.round(size / 1024 / 1024)} MB, and at most ${MAX_INDEX_BYTES / 1024 / 1024} MB is read`);
    const index = readIndex(fs.readFileSync(temp));
    if (!index.documents.length) throw new ScipError('the index has no files in it');
    return { index, said: r };
  } catch (e) {
    throw new Stop(`${INDEXER} ended well, but ${e.code === 'ENOENT' ? 'it wrote no index' : e.message}`);
  }
}

/**
 * Fails when the index lacks a project that was asked for and the indexer named an error: it ends well when it could
 * read only some of them. Without an error, such a tsconfig.json covers no file, as when a package has only a config
 * file outside its `include`. Returns those. One with any file of the index in its folder isn't among them: it can hold
 * nothing but references to the projects below it.
 */
function checkProjects({ index, said }, projects, projectOf) {
  const paths = index.documents.map((d) => toPosix(d.path)), own = new Set(paths.map(projectOf)), failed = /^\s*error\b/im.test(`${said.out}\n${said.err}`);
  const lacking = projects.filter((p) => !own.has(p) && (failed || !paths.some((x) => p === '.' || x.startsWith(`${p}/`))));
  const names = lacking.map((p) => toPosix(path.join(p, 'tsconfig.json')));
  if (!lacking.length || !failed) return names;
  throw new Stop([`${INDEXER} read nothing in ${lacking.length} of ${projects.length} TypeScript project(s): ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` … and ${names.length - 5} more` : ''}. Such a tsconfig.json has an error, or covers no file. The last it said:`, ...lastLines(said)].join('\n'));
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

/**
 * Whether the indexer and the leaves (lib/leaves.mjs) count the lines of this file alike. TypeScript also ends a line
 * at U+2028, at U+2029 and at a carriage return alone, and then its line numbers lead to other declarations.
 */
const linesAgree = (p) => { try { return !/\r(?!\n)|[\u2028\u2029]/.test(fs.readFileSync(path.join(root, p), 'utf8')); } catch { return false; } };

async function makeCalls(dir, archFile, scanFile, seconds) {
  if (!fs.existsSync(archFile)) throw new Stop('No map here (floorplan/architecture.json). Make the map first.');
  if (!fs.existsSync(scanFile)) throw new Stop('No scan here (floorplan/.cache/scan.json). Run refresh.mjs first, or scan.mjs and build.mjs for a new map.');
  let arch;
  try { arch = readJsonFile(archFile); } catch (e) { throw new Stop(`architecture.json is not valid JSON: ${e.message}`); }
  let scan = null;
  try { scan = readJsonFile(scanFile); } catch {}
  if (!Array.isArray(scan?.files)) throw new Stop('The scan (floorplan/.cache/scan.json) can\'t be read. Run refresh.mjs, or scan.mjs and build.mjs for a new map, to make it again.');
  if (scan.blueprint) throw new Off('blueprint', 'this map is a blueprint, so there is no code to read yet.');
  if (!modelOn(arch)) throw new Off('no-lanes', 'they need a map with lanes, and architecture.json declares no "lanes" (references/schema.md).');

  const files = mappedFiles(arch, scan).filter((f) => isTypeScript(f) && f.h);
  if (!files.length) throw new Off('no-typescript', 'they are for TypeScript, and the map has none.');
  const projectOf = projectFinder(), projects = [...new Set(files.map((f) => projectOf(f.path)))].filter((p) => p !== null).sort();
  if (!projects.length) throw new Off('no-tsconfig', 'no TypeScript file on the map has a tsconfig.json in a folder above it.');
  sweep(dir);

  // the text the index is made from: as on disk now, which can be newer than the scan
  const text = new Map(files.map((f) => [f.path, hashOf(root, f.path)]));
  const inScan = new Map(scan.files.map((f) => [f.path, f])), imports = importsOf(scan.edges);
  const isScanned = (p) => inScan.get(p)?.h === text.get(p), hasText = (p) => !!inScan.get(p)?.h;
  const newerThanScan = (list) => list.filter((p) => !isScanned(p));
  if (!args.force) {
    const saved = readCalls(dir);
    if (isUpToDate(saved, { root, projects, files: files.map((f) => f.path), imports, isScanned, hasText })) {
      const covered = new Set(saved.files.map(([p]) => p));
      return { calls: saved, upToDate: true, uncovered: files.map((f) => f.path).filter((p) => !covered.has(p)), newer: newerThanScan([...covered]), warnings: [], ms: { index: 0, map: 0 } };
    }
  }
  const indexer = chooseIndexer();
  const configs = projects.map((p) => [p, configHash(root, p) ?? '']);
  const imported = [...new Set(files.flatMap((f) => imports.get(f.path) || []))].filter((p) => hasText(p) && !text.has(p)).map((p) => [p, hashOf(root, p)]);
  keepOutOfGit(dir);
  fs.mkdirSync(path.join(dir, '.cache'), { recursive: true });
  const started = performance.now();
  const made = await makeIndex(dir, indexer, projects, seconds), { index } = made;
  const empty = checkProjects(made, projects, projectOf);
  const indexed = performance.now();
  const steady = new Set(files.filter((f) => text.get(f.path) && hashOf(root, f.path) === text.get(f.path)).map((f) => f.path)); // not edited meanwhile
  const known = scan.leaves?.version === LEAVES_VERSION;
  const read = files.filter((f) => steady.has(f.path) && linesAgree(f.path)).map((f) => ({ path: f.path, category: f.category, lang: f.lang, h: text.get(f.path), ...(known && f.leaves && f.h === text.get(f.path) ? { leaves: f.leaves } : {}) }));
  await addLeaves(root, read.filter((f) => !f.leaves));
  const { links, seen, unclear } = mapCalls(index, new Map(read.filter((f) => f.leaves).map((f) => [f.path, f])), projectOf);
  if (!index.documents.some((d) => text.has(toPosix(d.path)))) throw new Stop(`${INDEXER} read ${index.documents.length} files, and none of them is on the map.`);
  // links between declarations are never this rare, so then the symbols were not understood
  const uses = index.documents.filter((d) => seen.has(toPosix(d.path))).reduce((n, d) => n + d.occurrences.filter((o) => !o.definition).length, 0), warnings = [];
  if (empty.length) warnings.push(`${empty.length} TypeScript project(s) with no files: ${empty.slice(0, 5).join(', ')}${empty.length > 5 ? ` … and ${empty.length - 5} more` : ''}. Such a tsconfig.json is valid and covers no file`);
  if (!links.length && uses >= 20) warnings.push(`the index has ${uses.toLocaleString('en-US')} uses of names, and not one became a call link. Floorplan may not understand what this version of ${INDEXER} writes`);

  const covered = files.filter((f) => seen.has(f.path)).map((f) => f.path), uncovered = files.filter((f) => !seen.has(f.path)).map((f) => f.path);
  const calls = {
    schema: CALLS_SCHEMA, at: new Date().toISOString(), leaves: LEAVES_VERSION, indexer: { name: index.tool || INDEXER, version: index.version },
    projects: configs, files: covered.map((p) => [p, text.get(p)]), others: [...uncovered.map((p) => [p, steady.has(p) ? text.get(p) : null]), ...imported],
    // of a file that is newer than the scan, the scan doesn't know the imports
    imports: covered.filter((p) => isScanned(p) && imports.has(p)).map((p) => [p, imports.get(p).filter(hasText)]).filter(([, to]) => to.length), unclear, links,
  };
  const file = callsFile(dir), next = `${file}.tmp`;
  fs.writeFileSync(next, JSON.stringify(calls));
  fs.renameSync(next, file);
  return { calls, upToDate: false, uncovered, newer: newerThanScan(covered), warnings, ms: { index: Math.round(indexed - started), map: Math.round(performance.now() - indexed) } };
}

// ---------- the run ----------
const report = [];
let made = null, off = null, error = null, build = null, linksFile = null;
try {
  const dir = args.out ? path.resolve(String(args.out)) : mapDir(root);
  const file = (name, inMap) => (typeof args[name] === 'string' ? path.resolve(args[name]) : path.join(dir, ...inMap));
  const archFile = file('arch', ['architecture.json']), scanFile = file('scan', ['.cache', 'scan.json']);
  linksFile = toPosix(path.relative(root, callsFile(dir)));
  if (unattended && args['project-indexer']) throw new Stop('--project-indexer can\'t be used in unattended mode: nobody is there to say that this project\'s program may run.');
  const seconds = args.timeout === undefined ? 600 : Number(args.timeout);
  if (args.timeout === true || !(seconds > 0 && seconds <= 86400)) throw new Stop('--timeout needs a number of seconds, up to 86400');
  if (!args.out && !isMapDir(dir)) throw new Stop('No map here (floorplan/architecture.json). Make the map first.');
  made = await makeCalls(dir, archFile, scanFile, seconds);
  const { calls, upToDate, uncovered, newer, warnings } = made;
  report.push(`✓ ${calls.links.length.toLocaleString('en-US')} call links between declarations of ${calls.files.length.toLocaleString('en-US')} files, from ${calls.projects.length} TypeScript project(s), in calls.json${upToDate ? '. They are up to date: no file changed since, so the indexer was not run (--force runs it)' : ''}`);
  for (const w of warnings) report.push(`  ! ${w}`);
  if (uncovered.length && args['no-build']) report.push(`  ! ${uncovered.length} TypeScript file(s) not in the index, because no tsconfig.json covers them, they changed while it was made, or they can't be matched by line: ${uncovered.slice(0, 5).join(', ')}${uncovered.length > 5 ? ` … and ${uncovered.length - 5} more` : ''}`);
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
    ...(made ? { file: linksFile, upToDate: made.upToDate, warnings: made.warnings, indexer: calls.indexer, projects: calls.projects.map(([p]) => p), links: calls.links.length, files: { indexed: calls.files.length, notIndexed: made.uncovered, newerThanScan: made.newer }, ms: made.ms } : {}),
    build, report: report.join('\n'),
  });
} else console[error ? 'error' : 'log'](report.join('\n'));
if (error) process.exitCode = 1;
