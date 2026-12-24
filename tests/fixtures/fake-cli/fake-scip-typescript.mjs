#!/usr/bin/env node
// Stands in for scip-typescript in the tests (tests/fork-calls.test.mjs): it indexes nothing, but writes the part of
// the index in FAKE_SCIP that is in the projects it was given to --output. Like the real one, it goes on without a
// project whose tsconfig.json extends a file that isn't there, says so on stdout, and fails only when nothing is left.
// FAKE_SCIP_MODE makes it fail the other ways the real one can. FAKE_SCIP_LOG gets a line of JSON for each run.
import fs from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2), at = argv.indexOf('--output'), out = argv[at + 1], mode = process.env.FAKE_SCIP_MODE || '';
if (process.env.FAKE_SCIP_LOG) fs.appendFileSync(process.env.FAKE_SCIP_LOG, JSON.stringify({ cwd: process.cwd(), argv }) + '\n');
const index = fs.readFileSync(process.env.FAKE_SCIP);

/** The fields of a protobuf message that is well-formed, with bytes in every field: [{ field, value, whole }]. */
function fieldsOf(buf) {
  const list = [];
  let i = 0;
  const varint = () => { let n = 0, unit = 1, b; do { b = buf[i++]; n += (b & 0x7f) * unit; unit *= 128; } while (b >= 0x80); return n; };
  while (i < buf.length) {
    const from = i, tag = varint();
    let value = null;
    if (tag % 8 === 2) { const size = varint(); value = buf.subarray(i, i += size); } else varint();
    list.push({ field: Math.floor(tag / 8), value, whole: buf.subarray(from, i) });
  }
  return list;
}

const kept = new Set();
for (const p of argv.slice(at + 2)) {
  const dir = path.posix.normalize(p);
  if (!fs.existsSync(path.join(dir, 'tsconfig.json'))) { console.error(`error: no tsconfig.json in ${p}`); process.exit(1); }
  const base = /"extends"\s*:\s*"([^"]+)"/.exec(fs.readFileSync(path.join(dir, 'tsconfig.json'), 'utf8'))?.[1];
  if (base && !fs.existsSync(path.join(dir, base))) { console.log(`error TS5083: Cannot read file '${path.join(dir, base)}'.\n`); continue; }
  console.log(`+ ${p} (1ms)`);
  kept.add(dir);
}
const inKept = (doc) => { const file = fieldsOf(doc).find((f) => f.field === 1).value.toString(); return [...kept].some((d) => d === '.' || file.startsWith(`${d}/`)); };
const part = Buffer.concat(fieldsOf(index).filter((f) => f.field !== 2 || inKept(f.value)).map((f) => f.whole));

if (mode === 'fails') { // what the real one says about a tsconfig.json that isn't valid JSON
  fs.writeFileSync(out, index.subarray(0, 900));
  console.error('file:///opt/scip-typescript/dist/src/main.js:143\n        throw new Error(ts.formatDiagnostics([readResult.error], host));\n              ^\n');
  console.error('\u001b[31mError:\u001b[0m tsconfig.json(2,1): error TS1005: \',\' expected.\n');
  for (let i = 0; i < 12; i++) console.error(`    at ${['loadConfigFile (', 'Command.<anonymous> (', 'async '][i % 3]}file:///opt/scip-typescript/dist/src/main.js:${140 + i}:15${i % 3 < 2 ? ')' : ''}`);
  console.error('\nNode.js v24.0.0');
  process.exit(1);
}
if (mode === 'fails-on-stdout' || !kept.size) { console.log('error: no files got indexed'); process.exit(1); }
if (mode === 'edits') fs.appendFileSync(process.env.FAKE_SCIP_EDITS, '// saved while the indexer runs\n');
if (mode === 'hangs') { fs.writeFileSync(out, index.subarray(0, 900)); setInterval(() => {}, 1000); }
else if (mode !== 'writes-nothing') fs.writeFileSync(out, mode === 'truncated' ? part.subarray(0, 900) : part);
