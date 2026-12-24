// floorplan programs (fp2): starting a program and stopping it again. This is the only file that starts one whose name
// isn't written at the call, so tests/supply-chain.test.mjs pins who may import it and what they pass.
//
// startScript(file, args)            one of the skill's own scripts, in Node
// startProgram(program, args, opts)  any program, by its path

import { spawn } from 'node:child_process';

/**
 * Starts one of the skill's scripts in Node without waiting for it, so the caller can still answer a signal
 * and stop it. Returns { child, done }: `done` resolves (it never rejects) to { ok, code, out, err, result },
 * where `result` is its output read as JSON, or null.
 */
export const startScript = (file, args) => startProgram(process.execPath, [file, ...args]);

/**
 * The same for any program, given as a path with its arguments and never through a shell. `cwd` is where it
 * runs. With `timeout` (in ms) it is stopped when that is over, and done's result has `timedOut`. stop() stops it
 * at once. When it has a timeout, stopping it also stops what it started itself, except on Windows. `tail` keeps
 * only about that many bytes of what it says, the last ones.
 */
export function startProgram(program, args, { cwd, timeout, tail = Infinity } = {}) {
  const group = !!timeout && process.platform !== 'win32'; // a process group of its own, to stop as one
  const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: group });
  const said = { out: [], err: [] };
  const keep = (list) => { let size = 0; return (d) => { list.push(d); size += d.length; while (size - list[0].length >= tail) size -= list.shift().length; }; };
  child.stdout.on('data', keep(said.out));
  child.stderr.on('data', keep(said.err));
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) try { if (group) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
    child.stdout.destroy(); child.stderr.destroy(); // or a program it left behind could keep them open
  };
  let timedOut = false;
  const timer = timeout ? setTimeout(() => { timedOut = true; stop(); }, timeout) : null;
  const done = new Promise((resolve) => {
    const end = (code, error) => {
      clearTimeout(timer);
      const out = Buffer.concat(said.out).toString('utf8'), err = error ? String(error.message) : Buffer.concat(said.err).toString('utf8');
      let result = null;
      try { result = JSON.parse(out); } catch {}
      resolve({ ok: code === 0, code, out, err, result, ...(timedOut ? { timedOut } : {}) });
    };
    child.on('error', (e) => end(null, e));
    child.on('close', (code) => end(code));
  });
  return { child, stop, done };
}
