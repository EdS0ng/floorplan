// floorplan indexer lookup (fp2): where scripts/calls.mjs finds the program that reads the TypeScript code.
//
// A program is run only because somebody put it on this computer, never because a repository was cloned. So the
// lookup is on PATH. A copy inside the project is the project's choice: a package.json can name any package whose
// program has the right name. It is used only when a person asks for it (`fromProject`), and even then not when it
// came with the repo itself.
//
// findIndexer(opts)  { program, args } to start it, or { program: null, left, why }: `left` is a copy in the project
//                    that was found and not used, or null, and `why` is 'not-asked' or 'tracked'
// shippedWith(root, files)  whether git keeps one of these files, or the project's node_modules

import fs from 'node:fs';
import path from 'node:path';
import { gitRun } from './common.mjs';

const isInside = (dir, p) => { const r = path.relative(dir, p); return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)); };
const realOf = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
/** One spelling for the names that a disk may take for the same one: Node_modules is node_modules on most Macs. */
const fold = (s) => s.replace(/\\/g, '/').normalize('NFKC').toUpperCase().toLowerCase();

/** The top folder of the git repo around a folder, or null, also when git can't say. */
function repoOf(dir) {
  const { out } = gitRun(dir, ['rev-parse', '--show-toplevel']);
  return out ? realOf(out) : null;
}

/** The folders that count as the project: the root of the map, and the git repo around it. */
const projectOf = (root) => [root, realOf(root), repoOf(root)].filter(Boolean);
const inAny = (dirs, p) => !!p && dirs.some((d) => isInside(d, p));

/**
 * Whether one of `files` came with the repo it is in: git keeps it, or keeps anything in the project's own
 * node_modules. No answer from git (it is missing, or it fails, or the folder is no repo) counts as yes: then nothing
 * shows that the program was installed here. A link to somewhere outside the project is checked as a link only.
 */
export function shippedWith(root, files) {
  const project = projectOf(root), nodeModules = path.join(realOf(root) || root, 'node_modules');
  const places = [nodeModules, ...files.map((f) => path.join(realOf(path.dirname(f)) || path.dirname(f), path.basename(f))), ...[nodeModules, ...files].map(realOf)]
    .filter((p, i) => p && (i === 0 || inAny(project, p)));
  const tracked = new Map(); // the repo's top folder -> its files
  for (const place of new Set(places)) {
    const top = repoOf(path.dirname(place));
    if (!top) return true;
    if (!tracked.has(top)) {
      const { out } = gitRun(top, ['ls-files', '-z']);
      if (out === null) return true;
      tracked.set(top, out.split('\0').filter(Boolean).map(fold));
    }
    const p = fold(path.relative(top, place));
    if (tracked.get(top).some((t) => t === p || t.startsWith(`${p}/`))) return true;
  }
  return false;
}

/**
 * Finds the program `name`. `searchPath` is PATH, `fromProject` says that the copy in <root>/node_modules/.bin may be
 * used, and goes first. `main` is the script that a Windows .cmd file stands for, under its node_modules folder.
 */
export function findIndexer({ root, name, main, searchPath = process.env.PATH || '', platform = process.platform, fromProject = false }) {
  const win = platform === 'win32', names = win ? [`${name}.exe`, `${name}.cmd`] : [name];
  const own = path.join(root, 'node_modules', '.bin');
  const project = projectOf(root);
  // only full paths: a relative one in PATH depends on the folder this was started from
  const dirs = [own, ...searchPath.split(win ? ';' : ':').filter((d) => path.isAbsolute(d))];
  let left = null, why = null;
  for (const file of dirs.flatMap((d) => names.map((n) => path.join(d, n)))) {
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
    } catch { continue; }
    // npm's .cmd file can't be started without a shell, so Node runs the script it stands for
    const script = file.endsWith('.cmd') ? [path.join(path.dirname(file), '..'), path.join(path.dirname(file), 'node_modules')].map((d) => path.join(d, main)).find((f) => fs.existsSync(f)) : null;
    if (file.endsWith('.cmd') && !script) continue;
    const files = [file, script].filter(Boolean);
    // PATH can lead into the project too: `npm run` puts its node_modules/.bin there
    if ([...files, ...files.map(realOf)].some((f) => inAny(project, f))) {
      const no = shippedWith(root, files) ? 'tracked' : !fromProject ? 'not-asked' : null;
      if (no) { left ??= file; why ??= no; continue; }
    }
    return script ? { program: process.execPath, args: [script], left: null, why: null } : { program: file, args: [], left: null, why: null };
  }
  return { program: null, args: [], left, why };
}
