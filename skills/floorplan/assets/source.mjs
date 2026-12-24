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
export const NEVER_QUOTE = /(^|\/)\.env(\.|$)|(^|\/)\.(npmrc|netrc|pgpass|pypirc)$|\.(pem|key|p12|pfx|jks|keystore|crt|cer|tfvars)$|(^|\/)(id_(rsa|dsa|ecdsa|ed25519)|credentials?\.json|client_secret[^/]*\.json|service[-_]?account[^/]*\.json)$|secret/i;

// what one reply holds, and the biggest file that is read at all
export const LIMITS = { lines: 1000, bytes: 128 * 1024, lineChars: 500, fileBytes: 5 * 1024 * 1024 };

const no = (status, error) => ({ status, body: { error } });
/** A line number from the address, `missing` when it was left out, or null when it isn't one. */
const lineNumber = (v, missing) => (v === null ? missing : /^[0-9]{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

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
  if (NEVER_QUOTE.test(p)) return no(403, 'secret');

  let real, realRoot;
  try { realRoot = fs.realpathSync(root); real = fs.realpathSync(path.join(realRoot, p)); } catch { return no(404, 'gone'); }
  const inside = path.relative(realRoot, real).replace(/\\/g, '/');
  if (inside === '..' || inside.startsWith('../') || path.isAbsolute(inside)) return no(403, 'outside');
  // a link to another file in the project: that file has to be one the page may have too
  if (inside !== p) {
    if (NEVER_QUOTE.test(inside)) return no(403, 'secret');
    if (!onMap(inside)) return no(403, 'outside');
  }

  let data, stat;
  try {
    stat = fs.statSync(real);
    if (!stat.isFile()) return no(404, 'gone');
    if (stat.size > LIMITS.fileBytes) return no(413, 'too_big');
    data = fs.readFileSync(real);
  } catch { return no(404, 'gone'); }
  if (data.includes(0)) return no(415, 'binary'); // the scan's own test for a file that isn't text

  const text = data.toString('utf8');
  // the scan keeps a hash of each code file (scan.mjs); for any other file, the time it was last written has to do
  const changed = file.h ? crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) !== file.h : stat.mtimeMs > Date.parse(graph.meta.scanAt);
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
