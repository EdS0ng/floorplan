#!/usr/bin/env node
// Stands in for scip-typescript in the tests (tests/fork-calls.test.mjs): checks nothing and indexes nothing, but
// writes the index in FAKE_SCIP to --output. FAKE_SCIP_MODE makes it fail the ways the real one can.
import fs from 'node:fs';
const argv = process.argv.slice(2), out = argv[argv.indexOf('--output') + 1], mode = process.env.FAKE_SCIP_MODE || '';
if (process.env.FAKE_SCIP_LOG) fs.writeFileSync(process.env.FAKE_SCIP_LOG, JSON.stringify({ cwd: process.cwd(), argv }));
const index = fs.readFileSync(process.env.FAKE_SCIP);
if (mode === 'fails') { fs.writeFileSync(out, index.subarray(0, 900)); console.error('\u001b[31mError:\u001b[0m tsconfig.json(2,1): error TS1005'); process.exit(1); }
if (mode === 'fails-on-stdout') { console.log('error: no files got indexed'); process.exit(1); }
if (mode === 'hangs') { fs.writeFileSync(out, index.subarray(0, 900)); setInterval(() => {}, 1000); }
else if (mode !== 'writes-nothing') fs.writeFileSync(out, mode === 'truncated' ? index.subarray(0, 900) : index);
