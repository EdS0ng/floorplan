#!/usr/bin/env node
// Prints whether a floorplan already exists here and how stale it is. Never fails.
// usage: node status.mjs [root] [--json]
// --json prints one JSON object (floorplan/status-result@1) with "state": none | unbuilt | blueprint-started |
// blueprint | map, plus the text as "text".
import fs from 'node:fs';
import path from 'node:path';
import { git, mapDir, LEGACY_MAP_DIR, isMapDir, parseArgs, unattendedMode, printJson, readJsonFile } from './lib/common.mjs';
import { isUnbuiltClone, outsideMap } from './lib/tracked.mjs'; // fp2

const args = parseArgs(process.argv.slice(2));
unattendedMode(args);
const SCHEMA = 'floorplan/status-result@1';
const data = { schema: SCHEMA, ok: true, state: 'none', legacy: false };
const lines = [];
try {
  const root = path.resolve(args._[0] || '.');
  const legacy = !fs.existsSync(path.join(root, 'floorplan')) && isMapDir(path.join(root, LEGACY_MAP_DIR));
  data.legacy = legacy;
  if (legacy) lines.push(`(a map from before the rename is in ${LEGACY_MAP_DIR}/; the next scan, build or refresh moves it to floorplan/)`);
  const dir = legacy ? path.join(root, LEGACY_MAP_DIR) : mapDir(root, { migrate: false });
  const graphFile = path.join(dir, 'graph.json');
  const hasArch = fs.existsSync(path.join(dir, 'architecture.json'));
  // fp2: a map kept in git ("git": "authored") that was never built in this copy, as in a fresh clone, is a map to
  // refresh, not an "unbuilt" one: refresh.mjs scans and builds it first, where a first map would write the
  // committed architecture.json again. `built: false` tells it from a map that has a graph.json.
  if (isUnbuiltClone(dir, (a) => git(dir, a))) {
    Object.assign(data, { state: 'map', built: false });
    lines.push('map kept in git, not built in this copy yet (a fresh clone, for example): architecture.json is here, graph.json is not.');
    lines.push('A map exists: run refresh.mjs, which scans and builds it first, rather than starting over. Leave architecture.json as it is.');
  } else if (!fs.existsSync(graphFile)) { // fp2: else
    const hasPlan = fs.existsSync(path.join(dir, 'plan.json'));
    data.state = hasPlan ? 'blueprint-started' : hasArch ? 'unbuilt' : 'none';
    lines.push(hasPlan ? 'a blueprint was started (plan.json) but never drawn: write architecture.json if it is missing, then run plan.mjs and build.mjs.' : hasArch ? 'architecture.json exists but was never built: run build.mjs.' : 'none: no floorplan here yet (fresh run).');
  } else {
    const g = readJsonFile(graphFile);
    Object.assign(data, { builtAt: g.meta.generatedAt, files: g.meta.counts.files, nodes: g.nodes.length, agent: g.meta.agent || null });
    if (g.meta.blueprint) {
      data.state = 'blueprint';
      lines.push(`a blueprint (planned, not built${g.meta.blueprint.source ? `, from ${g.meta.blueprint.source}` : ''}) built ${g.meta.generatedAt}: ${g.meta.counts.files} planned files, ${g.nodes.length} nodes.\nTo change the plan, edit floorplan/plan.json and architecture.json, then run refresh.mjs (it redraws from plan.json). If the code now exists and the user wants a map of it, run refresh.mjs --from-code.`);
    } else {
      data.state = 'map';
      data.repos = [];
      lines.push(`map built ${g.meta.generatedAt} covering ${g.meta.counts.files} files, ${g.nodes.length} nodes.`);
      for (const r of g.meta.repos || []) {
        const abs = path.join(root, r.path);
        const head = git(abs, ['rev-parse', 'HEAD']);
        // compared: false when there's no commit to compare (no git repo now, or none when the map was built)
        if (!head || !r.head) { lines.push(`  ${r.path}: not a git repo now`); data.repos.push({ path: r.path, compared: false }); continue; }
        // fp2: outsideMap leaves the map folder's own files out of both counts (they can be tracked, with "git": "authored")
        const changed = head === r.head ? [] : (git(abs, ['diff', '--name-only', r.head, head, ...outsideMap(abs, dir)]) || '').split('\n').filter(Boolean);
        const dirty = (git(abs, ['status', '--porcelain', ...outsideMap(abs, dir)]) || '').split('\n').filter(Boolean).length;
        data.repos.push({ path: r.path, compared: true, sameCommit: head === r.head, changedFiles: changed.length, uncommitted: dirty });
        lines.push(`  ${r.path}: ${head === r.head ? 'same commit' : `${changed.length} file(s) changed since ${r.head.slice(0, 7)}`}${dirty ? `, ${dirty} uncommitted` : ''}`);
        if (changed.length) lines.push(`    e.g. ${changed.slice(0, 6).map((p) => (r.path === '.' ? p : `${r.path}/${p}`)).join(', ')}`);
      }
      lines.push('A map exists: update it with refresh.mjs (only changed files cost tokens) rather than starting over.');
    }
  }
} catch (e) {
  data.state = 'unknown';
  data.error = e.message;
  lines.push(`status unavailable (${e.message})`);
}
if (args.json) await printJson({ ...data, text: lines.join('\n') });
else console.log(lines.join('\n'));
