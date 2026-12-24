// floorplan source (fp2): the text of a file on the map, for the Code section of the side panel (ui/27-code.js).
// The build puts a copy next to serve.mjs, which answers GET /api/source with it once its own checks have passed (this
// machine's names only, same origin, the token). Plain Node: no dependencies. Nothing here writes, and no text it reads
// goes into graph.json, the page, an exported copy or the --artifact copy.
//
// GET /api/source?path=<a path on the map>&from=<line>&to=<line>     1-based and inclusive; both may be left out
//   200 { path, from, to, total, lines, cut, long, changed }
//         from, to   the lines in this reply. `to` is less than `from` when the file now ends before `from`
//         total      how many lines the file has now
//         cut        lines that were asked for are missing, because the reply reached LIMITS.lines or LIMITS.bytes.
//                    Without `to` the question is for the rest of the file
//         long       how many of the lines were cut to LIMITS.lineChars
//         changed    the file is not the one the map was built from, so a range from the map may be off
//   otherwise { error }: 400 bad_range · 403 secret, outside · 404 no_code, not_on_map, gone · 413 too_big · 415 binary
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Settings files and files named for secrets: never quoted in a worksheet (scripts/describe.mjs), never sent to the page.
// This rule is the worksheets' own. The page gets less still: see NEVER_SENT.
export const NEVER_QUOTE = /(^|\/)\.env(\.|$)|(^|\/)\.(npmrc|netrc|pgpass|pypirc)$|\.(pem|key|p12|pfx|jks|keystore|crt|cer|tfvars)$|(^|\/)(id_(rsa|dsa|ecdsa|ed25519)|credentials?\.json|client_secret[^/]*\.json|service[-_]?account[^/]*\.json)$|secret/i;

// More files that are kept for passwords and keys, or that often have one in them: never sent to the page. Each line
// is matched against the whole path, in any case. The names Health knows (scripts/lib/health.mjs) are among them.
export const NEVER_SENT = [
  /(^|\/)\.env[^/]*$|\.env(\.[^/]*)?$|(^|\/)\.?(\w+\.)?vars$/, // .env, .envrc, .env-production, prod.env, .dev.vars
  /(^|\/)\.(yarnrc(\.yml)?|git-credentials|gitconfig|htpasswd|htdigest|s3cfg|boto|my\.cnf|mylogin\.cnf|terraformrc|vault-token|dockercfg|dockerconfigjson)$/,
  /(^|\/)_?\.?(npmrc|netrc|pgpass|htpasswd|kubeconfig)$/,
  /(^|\/)\.(aws|ssh|gnupg|kube|azure|gcloud|docker)\//, // the folders where tools keep a sign-in
  /\.tfstate(\.[^/]*)?$|\.tfvars(\.json)?$|\.(ppk|kdbx|gpg|asc|keytab|ovpn|mobileprovision|p8)$/,
  /(^|\/)(database|credentials?|master|application|bootstrap)([-_.][^/]*)?\.(ya?ml|json|properties|toml|ini|xml|enc|conf|cfg)(\.enc)?$/,
  /(^|\/)credentials?$/,
  /(^|\/)(appsettings|local\.settings)([-_.][^/]*)?\.json$|(^|\/)(web|app|nuget|connectionstrings)(\.[^/]*)?\.config$/, // .NET and Azure
  /(^|\/)(docker-)?compose([-_.][^/]*)?\.ya?ml$|(^|\/)wp-config[^/]*\.php$/,
  /[-_.]key\.json$|firebase-adminsdk[^/]*\.json$|service[-_]?account[^/]*\.json$|client_secret[^/]*\.json$/, // Google's key files
].map((re) => new RegExp(re.source, 'i'));

/** Whether the page may not have a file, by its path. */
export const isPrivate = (p) => NEVER_QUOTE.test(p) || NEVER_SENT.some((re) => re.test(p));
/** The files in which Health found a password or a key, from graph.json. One set aside as "not a problem" stays here. */
const holdsSecret = (graph, p) => (graph.health?.issues || []).some((i) => ['secret', 'env-file'].includes(i.kind) && (i.locations || []).some((l) => l.file === p));

// what one reply holds, and the biggest file that is read at all
export const LIMITS = { lines: 1000, bytes: 128 * 1024, lineChars: 500, fileBytes: 5 * 1024 * 1024 };

const no = (status, error) => ({ status, body: { error } });
/** A line number from the address, `missing` when it was left out, or null when it isn't one. */
const lineNumber = (v, missing) => (v === null ? missing : /^[0-9]{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

/** Only for a file: one that is a link by now isn't followed, and a pipe doesn't wait for a writer. Windows has neither. */
const OPEN = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

/** Where a path of the project leads: { real, inside, id }, `inside` being the path in the project. Throws when nowhere. */
function lookUp(root, p) {
  const realRoot = fs.realpathSync(root), real = fs.realpathSync(path.join(realRoot, p)), { dev, ino } = fs.lstatSync(real, { bigint: true });
  return { real, inside: path.relative(realRoot, real).replace(/\\/g, '/'), id: `${dev}:${ino}` };
}

/**
 * Reads the file that `at` (from lookUp) was allowed for, through one open file, or returns the answer that says why
 * not. A path can lead to another file from one moment to the next, so the file that is open has to be the one that
 * was looked up, and the path still has to lead to it.
 */
function readAllowed(root, p, at) {
  let fd;
  try {
    fd = fs.openSync(at.real, OPEN);
    const stat = fs.fstatSync(fd, { bigint: true }), again = lookUp(root, p);
    if (!stat.isFile()) return { refused: no(404, 'gone') };
    if (`${stat.dev}:${stat.ino}` !== at.id || again.id !== at.id || again.real !== at.real) return { refused: no(404, 'gone') };
    if (stat.size > LIMITS.fileBytes) return { refused: no(413, 'too_big') };
    const data = Buffer.alloc(LIMITS.fileBytes + 1); // it can grow while it is read
    let size = 0;
    for (let n; size < data.length && (n = fs.readSync(fd, data, size, data.length - size, null)); size += n);
    return size > LIMITS.fileBytes ? { refused: no(413, 'too_big') } : { data: data.subarray(0, size), mtimeMs: Number(stat.mtimeMs) };
  } catch { return { refused: no(404, 'gone') }; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** The answer to one request, as { status, body }. `graph` is graph.json, `query` the request's URLSearchParams. */
export function readSource(root, graph, query) {
  // upstream's map (no lanes) has no Code section, and a blueprint has no code
  if (!graph.meta?.model || graph.meta.blueprint) return no(404, 'no_code');
  const from = lineNumber(query.get('from'), 1), to = lineNumber(query.get('to'), Infinity);
  if (from === null || to === null || to < from) return no(400, 'bad_range');
  // the path has to be one the map lists, letter for letter, so "..", an absolute path or another spelling finds nothing
  const p = query.get('path'), onMap = (x) => graph.files.find((f) => f.p === x);
  const file = onMap(p);
  if (!file) return no(404, 'not_on_map');
  const secret = (x) => isPrivate(x) || holdsSecret(graph, x);
  if (secret(p)) return no(403, 'secret');

  let at;
  try { at = lookUp(root, p); } catch { return no(404, 'gone'); }
  const { inside } = at;
  if (inside === '..' || inside.startsWith('../') || path.isAbsolute(inside)) return no(403, 'outside');
  // a link to another file in the project: that file has to be one the page may have too
  if (inside !== p) {
    if (secret(inside)) return no(403, 'secret');
    if (!onMap(inside)) return no(403, 'outside');
  }
  const { data, mtimeMs, refused } = readAllowed(root, p, at);
  if (refused) return refused;
  if (data.includes(0)) return no(415, 'binary'); // the scan's own test for a file that isn't text

  const text = data.toString('utf8');
  // the scan keeps a hash of each code file (scan.mjs); for any other file, the time it was last written has to do
  const changed = file.h ? crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) !== file.h : mtimeMs > Date.parse(graph.meta.scanAt);
  const all = text.replace(/^\uFEFF/, '').split('\n');
  if (all[all.length - 1] === '') all.pop(); // the end of the last line, not a line of its own
  const end = Math.min(to, all.length), lines = [];
  let bytes = 0, long = 0;
  for (let i = from - 1; i < end && lines.length < LIMITS.lines; i++) {
    let line = all[i].replace(/\r$/, '');
    const tooLong = line.length > LIMITS.lineChars;
    if (tooLong) line = line.slice(0, LIMITS.lineChars).replace(/[\uD800-\uDBFF]$/, ''); // not through the middle of a character
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > LIMITS.bytes) break;
    if (tooLong) long++;
    lines.push(line);
  }
  const last = from + lines.length - 1;
  return { status: 200, body: { path: p, from, to: last, total: all.length, lines, cut: last < end && from <= end, long, changed } };
}

/** Answers GET /api/source. */
export function sendSource(res, ...request) {
  const { status, body } = readSource(...request);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}
