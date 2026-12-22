// floorplan tracked mode (fp2): which of the map folder's files git keeps.
//
// By default the map folder ignores itself in git: nothing in it is committed, and a fresh clone has no map.
// A map whose architecture.json says  "git": "authored"  leaves the files people write for git to track and
// goes on ignoring the files the scripts generate. A fresh clone then holds the map's structure and its
// descriptions, and refresh.mjs builds the rest. The mode is per map, and has nothing to do with "lanes".
//
// gitMode(arch)               — the mode an architecture.json asks for: "authored", or null for the default.
// gitModeError(arch, hint)    — what is wrong with its "git" value, in the build's words, or null.
// gitModeOf(dir)              — the mode of the map in a folder, read from the architecture.json there.
// keepAuthored(dir, git)      — writes the folder's .gitignore for "authored", and returns a warning when git
//                               tracks a file there that isn't an authored one. common.mjs's keepOutOfGit calls it.
// lostKey(dir, git)           — a warning when the map is kept in git and its "git" key is gone, or null.
// isUnbuiltClone(dir, git)    — true for a map kept in git that was never built in this copy, as in a fresh clone.
// describedSince(opts)        — true when git shows that a description is at least as new as the code it is about.
// outsideMap(repoDir, dir)    — git arguments that leave the map folder out of a repo's status, diff or log.
//
// This file imports nothing from common.mjs, because common.mjs imports this file.
import fs from 'node:fs';
import path from 'node:path';

/** The values "git" takes. Without the key, the whole map folder stays out of git. */
export const GIT_MODES = ['authored'];
/** What "authored" leaves for git, next to the folder's own .gitignore: these files, and the JSON files in these folders. */
export const AUTHORED_FILES = ['architecture.json', 'custom-flows.json', 'health-dismissed.json'];
export const AUTHORED_DIRS = ['descriptions', 'plans'];

/**
 * The map folder's .gitignore in "authored" mode: everything is ignored, then the authored files are let back
 * in. A folder takes two lines, one for the folder and one for its JSON files, because git never looks inside
 * an ignored folder. The leading "/" ties each line to this folder, so a copy of architecture.json deeper down
 * (the server keeps some under .cache/) stays ignored. recent-work.json is rewritten on every update, and
 * everything else is generated, so they stay out.
 */
export const AUTHORED_IGNORE = [
  '# Floorplan keeps the files people write in this folder in git, and ignores the ones it generates.',
  '# That is "git": "authored" in architecture.json. To stop, take that line out, run git rm -r --cached on this folder,',
  '# and build again.',
  '# The build rewrites this file.',
  '*',
  '!/.gitignore',
  ...AUTHORED_FILES.map((f) => `!/${f}`),
  ...AUTHORED_DIRS.flatMap((d) => [`!/${d}/`, `!/${d}/*.json`]),
  '',
].join('\n');

const listWords = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
/** The build's GIT line for a map in "authored" mode with nothing to warn about (build.mjs puts "GIT  " before it). */
export const AUTHORED_NOTE = `floorplan/ leaves its authored files for git to track ("git": "authored"): ${listWords([...AUTHORED_FILES, ...AUTHORED_DIRS.map((d) => `${d}/`)])}. The generated files stay ignored`;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The mode an architecture.json asks for: "authored", or null for the default (the whole folder stays out of git). */
export const gitMode = (arch) => (isObj(arch) && arch.git === 'authored' ? 'authored' : null);

/** What is wrong with architecture.json's "git" value, as a build error, or null. `didYouMean` is build.mjs's. */
export function gitModeError(arch, didYouMean = () => '') {
  if (!isObj(arch) || arch.git === undefined || GIT_MODES.includes(arch.git)) return null;
  const said = String(JSON.stringify(arch.git)).slice(0, 60);
  return `git ${said} must be "authored" (keep the files people write in git), or left out to keep the whole map folder out of git${didYouMean(String(arch.git), GIT_MODES)}`;
}

/**
 * The mode of the map in `dir`, read from its architecture.json: "authored" or null. No architecture.json is
 * the default. When the file can't say (it isn't valid JSON just now, or its "git" value is one the build
 * rejects), the folder stays the way its .gitignore already has it, so a scan run in the middle of an edit
 * doesn't take a tracked map's files out of git's sight.
 */
export function gitModeOf(dir) {
  const file = path.join(dir, 'architecture.json');
  if (!fs.existsSync(file)) return null;
  let arch;
  try { arch = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch {}
  if (isObj(arch) && !gitModeError(arch)) return gitMode(arch);
  try { return letsAuthoredIn(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')) ? 'authored' : null; } catch { return null; }
}
/** True for the text of a .gitignore that "authored" mode wrote, in this version or another. */
const letsAuthoredIn = (text) => /^!\/architecture\.json\r?$/m.test(text);

/**
 * True when git itself holds the map folder's .gitignore in its "authored" form. Someone added that file on
 * purpose, so the map is kept in git whatever architecture.json says just now. It reads git's index, not the file
 * on disk: `git rm -r --cached` on the folder is then all it takes to leave the mode. A default map committed by
 * hand doesn't count, because its .gitignore (committed or not) is the one that ignores everything.
 */
const keptInGit = (dir, git) => letsAuthoredIn(git(['show', ':./.gitignore']) || '');

/**
 * keepOutOfGit's check before it puts the default .gitignore back. A map kept in git whose architecture.json has no
 * "git" key has most likely lost it, when the file was written again without it: the default .gitignore, and the
 * default advice to untrack the folder, would take the team's map out of git. Returns the warning to give, and the
 * folder is left as it is; or null for any other map. `git` is keepAuthored's.
 */
export function lostKey(dir, git) {
  if (!keptInGit(dir, git)) return null;
  const rel = path.basename(dir);
  return `${rel}/ is kept in git, but "git": "authored" is missing from architecture.json. The folder was left in tracked mode: its .gitignore was not changed. Put the key back at the top level of architecture.json. To stop keeping the map in git on purpose, leave the key out, run: git rm -r --cached ${rel}  (this keeps the files on disk), then build again`;
}

/** True for a path (relative to the map folder, forward slashes) that "authored" mode leaves for git. */
export const isAuthored = (p) => p === '.gitignore' || AUTHORED_FILES.includes(p) || AUTHORED_DIRS.some((d) => p.startsWith(`${d}/`) && /^[^/]+\.json$/.test(p.slice(d.length + 1)));

/** A path as one argument of a command someone will paste into a shell. */
const shellArg = (p) => (/^[\w.\/-]+$/.test(p) ? p : `'${p.replace(/'/g, "'\\''")}'`);
/** At most this many paths go into the command the warning prints. */
const MAX_UNTRACK = 12;

/**
 * "authored" mode's side of keepOutOfGit: writes the map folder's .gitignore (only when it differs, so a build
 * that changes nothing leaves a committed file alone) and returns a warning when git tracks files there that
 * aren't authored ones, else null. Ignoring a file doesn't untrack it, so the warning gives the command that does.
 * `git` runs git in the map folder: (args) => its output, or null when it fails.
 */
export function keepAuthored(dir, git) {
  const gi = path.join(dir, '.gitignore');
  fs.mkdirSync(dir, { recursive: true });
  // a checkout that turned the line ends into CRLF holds the same file
  try { if (!fs.existsSync(gi) || fs.readFileSync(gi, 'utf8').replace(/\r\n/g, '\n') !== AUTHORED_IGNORE) fs.writeFileSync(gi, AUTHORED_IGNORE); } catch {}
  const stray = (git(['ls-files', '-z', '--', '.']) || '').split('\0').filter((p) => p && !isAuthored(p));
  if (!stray.length) return null;
  const rel = path.basename(dir);
  // one argument per file or folder at the top; file by file inside descriptions/ and plans/, which hold authored files too
  const targets = [...new Set(stray.map((p) => (AUTHORED_DIRS.includes(p.split('/')[0]) ? p : p.split('/')[0])))];
  const more = targets.length > MAX_UNTRACK ? `; ${targets.length - MAX_UNTRACK} more are listed by: git ls-files ${rel}` : '';
  return `${stray.length} generated file(s) in ${rel}/ are committed to git ("git": "authored" keeps only the authored files there); they stay tracked until you run: git rm -r --cached -- ${targets.slice(0, MAX_UNTRACK).map((t) => shellArg(`${rel}/${t}`)).join(' ')}  (this keeps the files on disk${more})`;
}

/**
 * True for a map kept in git that was never built in this copy, which is what a fresh clone holds: its
 * architecture.json says "authored", and there is no graph.json yet. A folder with a plan.json is a blueprint
 * that was started, which plan.mjs draws, so it doesn't count. With `git` (keepAuthored's), a clone whose
 * architecture.json lost its "git" key counts too: its file is still the team's, not one to write again.
 */
export const isUnbuiltClone = (dir, git = () => null) => fs.existsSync(path.join(dir, 'architecture.json')) && !fs.existsSync(path.join(dir, 'graph.json')) && !fs.existsSync(path.join(dir, 'plan.json')) && (gitModeOf(dir) === 'authored' || keptInGit(dir, git));

/**
 * True when git shows that a description was written with the last change to its file, or after it: the commit that
 * brought the text in is the one that last touched the file (`code`), or comes after it in history. refresh.mjs asks
 * this about a text its last map did not carry, so a description a teammate wrote for the new code isn't flagged in
 * every clone. `store` is the file in descriptions/ that holds the text; both paths are absolute. `git` runs git in
 * the project's folder: (args) => its output, or null when it fails.
 *
 * It goes by the text and not by the last commit on `store`, because that file holds the descriptions of a whole
 * module. It goes by history and not by dates, because two branches say nothing about each other. Whatever git can't
 * show is false: no repo, a file with changes that aren't committed, a file git doesn't track, a text it can't find,
 * or a last change to the code with no commit before it, which in a shallow clone is only where the history was cut.
 */
export function describedSince({ code, store, description, git }) {
  const at = (args, ...files) => git(['--literal-pathspecs', ...args, '--', ...files]);
  if (at(['status', '--porcelain'], code, store) !== '') return false;
  const [changed, before] = (at(['log', '-1', '--no-show-signature', '--format=%H %P'], code) || '').split(' ');
  if (!changed || !before) return false;
  // the text the way the file spells it, which may escape other characters than JSON.stringify does
  const spelled = (fs.readFileSync(store, 'utf8').match(/"(?:[^"\\]|\\.)*"/g) || []).find((s) => { try { return JSON.parse(s) === description; } catch { return false; } });
  const written = spelled && at(['log', '-1', '--no-show-signature', '--format=%H', `-S${spelled}`], store);
  return !!written && git(['merge-base', '--is-ancestor', changed, written]) !== null;
}

/**
 * Arguments to end a `git status`, `git diff` or `git log` with, so the map folder's own files don't count as
 * the project's changes: in "authored" mode an edit to architecture.json is a real change in git, but it isn't
 * work on the code. Nothing when the map folder is outside the repo.
 */
export function outsideMap(repoDir, dir) {
  const rel = path.relative(repoDir, dir).replace(/\\/g, '/');
  return !rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) ? [] : ['--', '.', `:(exclude)${rel}`];
}
